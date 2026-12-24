/**
 * Unified composable WebGPU RenderGraph executing over `@periberri/hal`'s `GpuDevice`.
 * Supports both real WebGPU/wgpu backends and `HeadlessGpuDevice` for deterministic tests.
 */

import {
  beginSpan,
  endSpan,
  registerSpan,
  GpuTextureUsage,
  type GpuCommandEncoder,
  type GpuDevice,
  type GpuTextureFormat,
  type GpuTextureHandle,
  type SpanId,
} from '@periberri/hal';

export interface NamedTargetDesc {
  readonly width?: number;
  readonly height?: number;
  readonly format?: GpuTextureFormat;
  readonly usage?: number;
  readonly matchViewport?: boolean;
  readonly sampleCount?: number;
}

interface ManagedTarget {
  handle: GpuTextureHandle;
  width: number;
  height: number;
  format: GpuTextureFormat;
  usage: number;
  matchViewport: boolean;
  sampleCount: number;
}

/** Shared render targets & named GPU resources managed by the `RenderGraph`. */
export class RenderGraphResources {
  private readonly targets = new Map<string, ManagedTarget>();
  private readonly gpu: GpuDevice;

  constructor(gpu: GpuDevice) {
    this.gpu = gpu;
  }

  ensureTarget(name: string, desc: NamedTargetDesc = {}): GpuTextureHandle {
    const matchViewport = desc.matchViewport ?? (desc.width === undefined && desc.height === undefined);
    const width = Math.max(1, desc.width ?? this.gpu.width);
    const height = Math.max(1, desc.height ?? this.gpu.height);
    const format = desc.format ?? this.gpu.preferredFormat;
    const usage =
      desc.usage ??
      (GpuTextureUsage.RENDER_ATTACHMENT | GpuTextureUsage.TEXTURE_BINDING | GpuTextureUsage.COPY_SRC);

    const sampleCount = desc.sampleCount ?? 1;

    const existing = this.targets.get(name);
    if (
      existing &&
      existing.width === width &&
      existing.height === height &&
      existing.format === format &&
      existing.usage === usage &&
      existing.sampleCount === sampleCount
    ) {
      return existing.handle;
    }

    if (existing) {
      this.gpu.destroyTexture(existing.handle);
    }

    const handle = this.gpu.createTexture({
      label: `render-target:${name}`,
      width,
      height,
      format,
      usage,
      sampleCount,
    });
    this.targets.set(name, { handle, width, height, format, usage, matchViewport, sampleCount });
    return handle;
  }

  getTarget(name: string): GpuTextureHandle | undefined {
    return this.targets.get(name)?.handle;
  }

  resizeViewport(width: number, height: number): void {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    for (const [name, target] of this.targets) {
      if (!target.matchViewport) continue;
      if (target.width === w && target.height === h) continue;
      this.gpu.destroyTexture(target.handle);
      const handle = this.gpu.createTexture({
        label: `render-target:${name}`,
        width: w,
        height: h,
        format: target.format,
        usage: target.usage,
        sampleCount: target.sampleCount,
      });
      target.handle = handle;
      target.width = w;
      target.height = h;
    }
  }

  destroy(): void {
    for (const target of this.targets.values()) {
      this.gpu.destroyTexture(target.handle);
    }
    this.targets.clear();
  }
}

export interface RenderPassContext {
  readonly gpu: GpuDevice;
  readonly encoder: GpuCommandEncoder;
  /** Current frame output texture (usually swapchain or redirected offscreen staging target). */
  targetTexture: GpuTextureHandle;
  /** Shared depth texture when `enableDepth` is true. */
  readonly depthTexture: GpuTextureHandle | null;
  readonly width: number;
  readonly height: number;
  readonly frameIndex: number;
  readonly dt: number;
  readonly resources: RenderGraphResources;
  /** True for the first color pass targeting `targetTexture` (used to choose `clear` vs `load`). */
  clearedTargets: Set<GpuTextureHandle>;
  /**
   * Calls `run` once the commands of the frame have been submitted. What a pass creates for one frame has to live until
   * then, so it is destroyed here.
   */
  afterSubmit(run: () => void): void;
}

export interface RenderPass {
  readonly name: string;
  enabled?: boolean;
  order?: number;
  setup?(gpu: GpuDevice, resources: RenderGraphResources): void;
  execute(ctx: RenderPassContext): void;
  resize?(gpu: GpuDevice, width: number, height: number): void;
  destroy?(gpu: GpuDevice): void;
}

export interface RenderGraphOptions {
  readonly enableDepth?: boolean;
  readonly depthFormat?: GpuTextureFormat;
}

export interface RenderFrameStats {
  readonly frameIndex: number;
  readonly executedPasses: readonly string[];
  readonly width: number;
  readonly height: number;
}

interface PassEntry {
  readonly pass: RenderPass;
  readonly insertionOrder: number;
  readonly span: SpanId;
  initialized: boolean;
}

export class RenderGraph {
  readonly gpu: GpuDevice;
  readonly resources: RenderGraphResources;

  private readonly entries: PassEntry[] = [];
  private readonly enableDepth: boolean;
  private readonly depthFormat: GpuTextureFormat;
  private nextInsertionOrder = 0;
  private frameIndex = 0;
  private lastWidth: number;
  private lastHeight: number;
  private depthTexture: GpuTextureHandle | null = null;
  private destroyed = false;

  constructor(gpu: GpuDevice, options?: RenderGraphOptions) {
    this.gpu = gpu;
    this.resources = new RenderGraphResources(gpu);
    this.enableDepth = options?.enableDepth ?? true;
    this.depthFormat = options?.depthFormat ?? 'depth24plus';
    this.lastWidth = gpu.width;
    this.lastHeight = gpu.height;
    if (this.enableDepth) {
      this.depthTexture = this.resources.ensureTarget('__depth', {
        format: this.depthFormat,
        usage: GpuTextureUsage.RENDER_ATTACHMENT,
        matchViewport: true,
      });
    }
  }

  addPass(pass: RenderPass): this {
    if (this.entries.some((e) => e.pass.name === pass.name)) {
      throw new Error(`RenderPass "${pass.name}" is already registered in RenderGraph`);
    }
    const entry: PassEntry = {
      pass,
      insertionOrder: this.nextInsertionOrder++,
      span: registerSpan(`pass ${pass.name}`),
      initialized: false,
    };
    this.entries.push(entry);
    this.entries.sort((a, b) => {
      const orderDiff = (a.pass.order ?? 0) - (b.pass.order ?? 0);
      return orderDiff !== 0 ? orderDiff : a.insertionOrder - b.insertionOrder;
    });
    return this;
  }

  removePass(name: string): boolean {
    const idx = this.entries.findIndex((e) => e.pass.name === name);
    if (idx === -1) return false;
    const [removed] = this.entries.splice(idx, 1);
    if (removed && removed.initialized) {
      removed.pass.destroy?.(this.gpu);
    }
    return true;
  }

  getPass<T extends RenderPass = RenderPass>(name: string): T | undefined {
    const entry = this.entries.find((e) => e.pass.name === name);
    return entry?.pass as T | undefined;
  }

  setPassEnabled(name: string, enabled: boolean): void {
    const entry = this.entries.find((e) => e.pass.name === name);
    if (entry) {
      entry.pass.enabled = enabled;
    }
  }

  listPasses(): readonly string[] {
    return this.entries.map((e) => e.pass.name);
  }

  resize(width: number, height: number): void {
    const w = Math.max(1, width);
    const h = Math.max(1, height);
    if (this.gpu.width !== w || this.gpu.height !== h) {
      this.gpu.resize(w, h);
    }
    this.lastWidth = w;
    this.lastHeight = h;
    this.resources.resizeViewport(w, h);
    if (this.enableDepth) {
      this.depthTexture = this.resources.getTarget('__depth') ?? null;
    }
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i]!;
      if (entry.initialized) {
        entry.pass.resize?.(this.gpu, w, h);
      }
    }
  }

  /** Draws the passes into the current surface texture. The app presents it, once everything else of the frame is on it. */
  renderFrame(dt = 1 / 60): RenderFrameStats {
    if (this.destroyed) {
      throw new Error('Cannot renderFrame on a destroyed RenderGraph');
    }

    if (this.gpu.width !== this.lastWidth || this.gpu.height !== this.lastHeight) {
      this.resize(this.gpu.width, this.gpu.height);
    }

    const encoder = this.gpu.createCommandEncoder();
    const targetTexture = this.gpu.getCurrentTexture();
    const clearedTargets = new Set<GpuTextureHandle>();
    const executedPasses: string[] = [];
    const cleanups: (() => void)[] = [];

    const ctx: RenderPassContext = {
      gpu: this.gpu,
      encoder,
      targetTexture,
      depthTexture: this.depthTexture,
      width: this.gpu.width,
      height: this.gpu.height,
      frameIndex: this.frameIndex,
      dt,
      resources: this.resources,
      clearedTargets,
      afterSubmit: (run) => cleanups.push(run),
    };

    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i]!;
      if (entry.pass.enabled === false) continue;
      if (!entry.initialized) {
        entry.pass.setup?.(this.gpu, this.resources);
        entry.initialized = true;
      }
      beginSpan(entry.span);
      entry.pass.execute(ctx);
      endSpan(entry.span);
      executedPasses.push(entry.pass.name);
    }

    const cmdBuffer = encoder.finish();
    this.gpu.submit([cmdBuffer]);
    for (const run of cleanups) run();

    const stats: RenderFrameStats = {
      frameIndex: this.frameIndex,
      executedPasses,
      width: this.gpu.width,
      height: this.gpu.height,
    };
    this.frameIndex += 1;
    return stats;
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    for (let i = 0; i < this.entries.length; i++) {
      const entry = this.entries[i]!;
      if (entry.initialized) {
        entry.pass.destroy?.(this.gpu);
      }
    }
    this.entries.length = 0;
    this.resources.destroy();
  }
}

/**
 * Browser / WebGPU Platform HAL implementation.
 *
 * Implements:
 * - WebGpuDevice (navigator.gpu + GPUCanvasContext)
 * - WebWindowSurface (<canvas>, ResizeObserver, requestAnimationFrame, Fullscreen)
 * - WebInputDevice (DOM Keyboard/Mouse/PointerLock/Gamepad/Touch)
 * - WebAudioSink (AudioContext, mixing with the nodes of the Web Audio API)
 * - WebWorkerPool (IN_FLIGHT = 2 Transferable ArrayBuffer ping-pong)
 * - WebNetTransport (fetch, WebSocket, RTCDataChannel / BroadcastChannel PeerChannel)
 * - WebAssetStorage (fetch Range for .pak + IndexedDB for .psav saves)
 */

/// <reference types="@webgpu/types" />

import type { RequestInfo } from '@periberri/fetch';
import {
  WORKER_IN_FLIGHT,
  bytesPerPixel,
  type AssetStorage,
  type FrameCallback,
  type GamepadSnapshot,
  type GpuBindGroupDesc,
  type GpuBindGroupHandle,
  type GpuBindGroupLayoutDesc,
  type GpuBindGroupLayoutHandle,
  type GpuBufferDesc,
  type GpuBufferHandle,
  type GpuCommandBufferHandle,
  type GpuCommandEncoder,
  type GamePage,
  type GpuDevice,
  type GpuPipelineDesc,
  type GpuPipelineHandle,
  type GpuRenderPassEncoder,
  type GpuSamplerDesc,
  type GpuSamplerHandle,
  type GpuShaderDesc,
  type GpuShaderHandle,
  type GpuTextureDesc,
  type GpuTextureFormat,
  type GpuTextureHandle,
  type HalBundle,
  type HttpRequestInit,
  type HttpResponse,
  matchesAnyKeyChord,
  type InlineWorkerHandler,
  type BrowserDefaultRules,
  type InputDevice,
  type InputDeviceEvent,
  type TextInputField,
  type KeyCode,
  type NetTransport,
  type PeerChannel,
  type PeerConnection,
  type PeerConnectionOptions,
  type PeerPacket,
  type PeerSignal,
  type ReliabilityMode,
  type RenderPassDesc,
  type TouchArea,
  type TouchPoint,
  type WebSocketChannel,
  type WebSocketReadyState,
  type WindowSize,
  type WindowSurface,
  type WorkerPool,
  type WorkerResponse,
} from '../index.ts';
import { TouchMouse } from '../touchMouse.ts';
import { fetchWithPlatform } from '../native/platformFetch.ts';
import { InlineWorkerPool } from '../worker.ts';
import { WebAudioSink } from './audioSink.ts';
import { setElementFullscreen, watchPixelRatio } from './mainThread.ts';
import { CanvasTextInput } from './textInput.ts';

export { createWorkerHal, type WorkerHalOptions } from './workerHal.ts';
export { WebAudioSink };
export { hostWorkerGame, type WorkerGameHost } from './workerHost.ts';

function toBufferSource(data: ArrayBufferView | ArrayBuffer): ArrayBuffer {
  if (data instanceof ArrayBuffer) return data;
  if (data.buffer instanceof ArrayBuffer && data.byteOffset === 0 && data.byteLength === data.buffer.byteLength) {
    return data.buffer;
  }
  const copy = new Uint8Array(data.byteLength);
  copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
  return copy.buffer;
}

// ---------------------------------------------------------------------------
// WebGpuDevice
// ---------------------------------------------------------------------------

export class WebGpuDevice implements GpuDevice {
  readonly backend = 'webgpu' as const;
  readonly preferredFormat: GpuTextureFormat;
  width: number;
  height: number;

  private readonly device: GPUDevice;
  private readonly context: GPUCanvasContext;
  private nextId = 1;
  private readonly buffers = new Map<GpuBufferHandle, GPUBuffer>();
  private readonly textures = new Map<GpuTextureHandle, GPUTexture>();
  private readonly textureViews = new Map<GpuTextureHandle, GPUTextureView>();
  private readonly samplers = new Map<GpuSamplerHandle, GPUSampler>();
  private readonly shaders = new Map<GpuShaderHandle, GPUShaderModule>();
  private readonly pipelines = new Map<GpuPipelineHandle, GPURenderPipeline>();
  private readonly bindGroupLayouts = new Map<GpuBindGroupLayoutHandle, GPUBindGroupLayout>();
  private readonly bindGroups = new Map<GpuBindGroupHandle, GPUBindGroup>();
  private readonly commandBuffers = new Map<GpuCommandBufferHandle, GPUCommandBuffer>();
  private readonly swapchainHandle: GpuTextureHandle;

  constructor(
    device: GPUDevice,
    context: GPUCanvasContext,
    preferredFormat: GpuTextureFormat,
    width: number,
    height: number,
  ) {
    this.device = device;
    this.context = context;
    this.preferredFormat = preferredFormat;
    this.width = width;
    this.height = height;
    this.swapchainHandle = this.allocHandle<GpuTextureHandle>();
    this.configureCanvas();
    // WebGPU reports validation failures only through this event; without it a bad draw is just a blank canvas.
    device.addEventListener('uncapturederror', (event) => {
      console.error(`[WebGpuDevice] ${event.error.message}`);
    });
    void device.lost.then((info) => {
      if (info.reason !== 'destroyed') console.error(`[WebGpuDevice] device lost: ${info.message}`);
    });
  }

  private configureCanvas(): void {
    this.context.configure({
      device: this.device,
      format: this.preferredFormat as GPUTextureFormat,
      alphaMode: 'premultiplied',
    });
  }

  private allocHandle<T extends number>(): T {
    return this.nextId++ as T;
  }

  createBuffer(desc: GpuBufferDesc): GpuBufferHandle {
    const handle = this.allocHandle<GpuBufferHandle>();
    const buf = this.device.createBuffer({
      label: desc.label,
      size: desc.size,
      usage: desc.usage,
    });
    this.buffers.set(handle, buf);
    return handle;
  }

  writeBuffer(handle: GpuBufferHandle, data: ArrayBufferView | ArrayBuffer, offset = 0): void {
    const buf = this.buffers.get(handle);
    if (!buf) throw new Error(`Unknown WebGPU buffer handle ${handle}`);
    this.device.queue.writeBuffer(buf, offset, toBufferSource(data));
  }

  destroyBuffer(handle: GpuBufferHandle): void {
    const buf = this.buffers.get(handle);
    if (buf) {
      buf.destroy();
      this.buffers.delete(handle);
    }
  }

  createTexture(desc: GpuTextureDesc): GpuTextureHandle {
    const handle = this.allocHandle<GpuTextureHandle>();
    const tex = this.device.createTexture({
      label: desc.label,
      size: {
        width: desc.width,
        height: desc.height,
        depthOrArrayLayers: desc.depthOrArrayLayers ?? 1,
      },
      mipLevelCount: desc.mipLevelCount ?? 1,
      sampleCount: desc.sampleCount ?? 1,
      format: desc.format as GPUTextureFormat,
      usage: desc.usage,
    });
    this.textures.set(handle, tex);
    this.textureViews.set(handle, tex.createView());
    return handle;
  }

  writeTexture(
    handle: GpuTextureHandle,
    data: ArrayBufferView | ArrayBuffer,
    width: number,
    height: number,
    bytesPerRow?: number,
    mipLevel = 0,
  ): void {
    const tex = this.textures.get(handle);
    if (!tex) throw new Error(`Unknown WebGPU texture handle ${handle}`);
    this.device.queue.writeTexture(
      { texture: tex, mipLevel },
      toBufferSource(data),
      { bytesPerRow: bytesPerRow ?? width * bytesPerPixel(tex.format as GpuTextureFormat), rowsPerImage: height },
      { width, height, depthOrArrayLayers: 1 },
    );
  }

  destroyTexture(handle: GpuTextureHandle): void {
    const tex = this.textures.get(handle);
    if (tex) {
      tex.destroy();
      this.textures.delete(handle);
      this.textureViews.delete(handle);
    }
  }

  createSampler(desc: GpuSamplerDesc = {}): GpuSamplerHandle {
    const handle = this.allocHandle<GpuSamplerHandle>();
    const sampler = this.device.createSampler({
      label: desc.label,
      magFilter: desc.magFilter ?? 'linear',
      minFilter: desc.minFilter ?? 'linear',
      mipmapFilter: desc.mipmapFilter ?? 'linear',
      addressModeU: desc.addressModeU ?? 'clamp-to-edge',
      addressModeV: desc.addressModeV ?? 'clamp-to-edge',
    });
    this.samplers.set(handle, sampler);
    return handle;
  }

  destroySampler(handle: GpuSamplerHandle): void {
    this.samplers.delete(handle);
  }

  createShaderModule(desc: GpuShaderDesc): GpuShaderHandle {
    const handle = this.allocHandle<GpuShaderHandle>();
    const mod = this.device.createShaderModule({
      label: desc.label,
      code: desc.code,
    });
    this.shaders.set(handle, mod);
    return handle;
  }

  createRenderPipeline(desc: GpuPipelineDesc): GpuPipelineHandle {
    const module = this.shaders.get(desc.shader);
    if (!module) throw new Error(`Unknown WebGPU shader handle ${desc.shader}`);
    const handle = this.allocHandle<GpuPipelineHandle>();

    const pipeline = this.device.createRenderPipeline({
      label: desc.label,
      layout: desc.bindGroupLayouts
        ? this.device.createPipelineLayout({
            bindGroupLayouts: desc.bindGroupLayouts.map((layout) => this.resolveBindGroupLayout(layout)),
          })
        : 'auto',
      vertex: {
        module,
        entryPoint: desc.vertexEntryPoint ?? 'vs_main',
        buffers: desc.vertexBuffers
          ? desc.vertexBuffers.map((vb) => ({
              arrayStride: vb.arrayStride,
              stepMode: vb.stepMode ?? 'vertex',
              attributes: vb.attributes.map((attr) => ({
                shaderLocation: attr.shaderLocation,
                offset: attr.offset,
                format: attr.format as GPUVertexFormat,
              })),
            }))
          : [],
      },
      fragment: {
        module,
        entryPoint: desc.fragmentEntryPoint ?? 'fs_main',
        targets: [
          {
            format: (desc.colorFormat ?? this.preferredFormat) as GPUTextureFormat,
            blend: desc.blend,
            writeMask: desc.colorWriteMask,
          },
        ],
      },
      primitive: {
        topology: desc.topology ?? 'triangle-list',
        cullMode: desc.cullMode ?? 'none',
      },
      depthStencil: desc.depthFormat
        ? {
            format: desc.depthFormat as GPUTextureFormat,
            depthWriteEnabled: desc.depthWriteEnabled ?? true,
            depthCompare: desc.depthCompare ?? 'less',
            depthBias: desc.depthBias,
            depthBiasSlopeScale: desc.depthBiasSlopeScale,
            stencilFront: desc.stencil,
            stencilBack: desc.stencil,
          }
        : undefined,
      multisample: { count: desc.sampleCount ?? 1 },
    });

    this.pipelines.set(handle, pipeline);
    return handle;
  }

  createBindGroupLayout(desc: GpuBindGroupLayoutDesc): GpuBindGroupLayoutHandle {
    const handle = this.allocHandle<GpuBindGroupLayoutHandle>();
    const layout = this.device.createBindGroupLayout({
      label: desc.label,
      entries: desc.entries.map((entry): GPUBindGroupLayoutEntry => {
        const { binding, visibility } = entry;
        if (entry.type === 'texture') return { binding, visibility, texture: {} };
        if (entry.type === 'sampler') return { binding, visibility, sampler: {} };
        return {
          binding,
          visibility,
          buffer: { type: entry.type, hasDynamicOffset: entry.hasDynamicOffset ?? false },
        };
      }),
    });
    this.bindGroupLayouts.set(handle, layout);
    return handle;
  }

  private resolveBindGroupLayout(handle: GpuBindGroupLayoutHandle): GPUBindGroupLayout {
    const layout = this.bindGroupLayouts.get(handle);
    if (!layout) throw new Error(`Unknown WebGPU bind group layout handle ${handle}`);
    return layout;
  }

  private bindGroupLayoutOf(desc: GpuBindGroupDesc): GPUBindGroupLayout {
    if (desc.layout !== undefined) return this.resolveBindGroupLayout(desc.layout);
    const pipeline = this.pipelines.get(desc.pipeline);
    if (!pipeline) throw new Error(`Unknown WebGPU pipeline handle ${desc.pipeline}`);
    return pipeline.getBindGroupLayout(desc.groupIndex ?? 0);
  }

  createBindGroup(desc: GpuBindGroupDesc): GpuBindGroupHandle {
    const handle = this.allocHandle<GpuBindGroupHandle>();

    const entries: GPUBindGroupEntry[] = desc.entries.map((entry) => {
      const res = entry.resource;
      if (res.type === 'buffer') {
        const buffer = this.buffers.get(res.buffer);
        if (!buffer) throw new Error(`Unknown WebGPU buffer handle ${res.buffer}`);
        return {
          binding: entry.binding,
          resource: { buffer, offset: res.offset, size: res.size },
        };
      }
      if (res.type === 'texture') {
        const view = this.resolveTextureView(res.texture);
        return { binding: entry.binding, resource: view };
      }
      const sampler = this.samplers.get(res.sampler);
      if (!sampler) throw new Error(`Unknown WebGPU sampler handle ${res.sampler}`);
      return { binding: entry.binding, resource: sampler };
    });

    const bg = this.device.createBindGroup({
      label: desc.label,
      layout: this.bindGroupLayoutOf(desc),
      entries,
    });
    this.bindGroups.set(handle, bg);
    return handle;
  }

  destroyBindGroup(handle: GpuBindGroupHandle): void {
    this.bindGroups.delete(handle);
  }

  private resolveTextureView(handle: GpuTextureHandle): GPUTextureView {
    if (handle === this.swapchainHandle) {
      return this.context.getCurrentTexture().createView();
    }
    const view = this.textureViews.get(handle);
    if (!view) throw new Error(`Unknown WebGPU texture handle ${handle}`);
    return view;
  }

  getCurrentTexture(): GpuTextureHandle {
    return this.swapchainHandle;
  }

  createCommandEncoder(): GpuCommandEncoder {
    const encoder = this.device.createCommandEncoder();
    const self = this;
    return {
      beginRenderPass(desc: RenderPassDesc): GpuRenderPassEncoder {
        const depthStencil = desc.depthStencilAttachment;
        const hasStencil =
          depthStencil !== undefined &&
          self.textures.get(depthStencil.texture)?.format === 'depth24plus-stencil8';
        const pass = encoder.beginRenderPass({
          label: desc.label,
          colorAttachments: desc.colorAttachments.map((att) => ({
            view: self.resolveTextureView(att.texture),
            resolveTarget:
              att.resolveTarget === undefined ? undefined : self.resolveTextureView(att.resolveTarget),
            loadOp: att.loadOp,
            storeOp: att.storeOp,
            clearValue: att.clearValue,
          })),
          depthStencilAttachment: depthStencil
            ? {
                view: self.resolveTextureView(depthStencil.texture),
                depthLoadOp: depthStencil.depthLoadOp ?? 'clear',
                depthStoreOp: depthStencil.depthStoreOp ?? 'store',
                depthClearValue: depthStencil.depthClearValue ?? 1.0,
                ...(hasStencil && {
                  stencilLoadOp: depthStencil.stencilLoadOp ?? 'clear',
                  stencilStoreOp: depthStencil.stencilStoreOp ?? 'store',
                  stencilClearValue: depthStencil.stencilClearValue ?? 0,
                }),
              }
            : undefined,
        });
        return {
          setPipeline(pipeline) {
            const p = self.pipelines.get(pipeline);
            if (!p) throw new Error(`Unknown pipeline ${pipeline}`);
            pass.setPipeline(p);
          },
          setBindGroup(index, bindGroup, dynamicOffsets) {
            const bg = self.bindGroups.get(bindGroup);
            if (!bg) throw new Error(`Unknown bindGroup ${bindGroup}`);
            // Chromium's JIT-optimized setBindGroup throws on an explicit `undefined`
            // once the same call site has also passed arrays.
            if (dynamicOffsets) pass.setBindGroup(index, bg, dynamicOffsets);
            else pass.setBindGroup(index, bg);
          },
          setVertexBuffer(slot, buffer, offset = 0) {
            const b = self.buffers.get(buffer);
            if (!b) throw new Error(`Unknown vertex buffer ${buffer}`);
            pass.setVertexBuffer(slot, b, offset);
          },
          setIndexBuffer(buffer, format, offset = 0) {
            const b = self.buffers.get(buffer);
            if (!b) throw new Error(`Unknown index buffer ${buffer}`);
            pass.setIndexBuffer(b, format, offset);
          },
          setViewport(x, y, width, height, minDepth = 0, maxDepth = 1) {
            pass.setViewport(x, y, width, height, minDepth, maxDepth);
          },
          setScissorRect(x, y, width, height) {
            pass.setScissorRect(x, y, width, height);
          },
          draw(vertexCount, instanceCount = 1, firstVertex = 0, firstInstance = 0) {
            pass.draw(vertexCount, instanceCount, firstVertex, firstInstance);
          },
          drawIndexed(indexCount, instanceCount = 1, firstIndex = 0, baseVertex = 0, firstInstance = 0) {
            pass.drawIndexed(indexCount, instanceCount, firstIndex, baseVertex, firstInstance);
          },
          end() {
            pass.end();
          },
        };
      },
      copyBufferToBuffer(src, srcOffset, dst, dstOffset, size) {
        const srcBuf = self.buffers.get(src);
        const dstBuf = self.buffers.get(dst);
        if (!srcBuf || !dstBuf) throw new Error('Unknown buffer in copyBufferToBuffer');
        encoder.copyBufferToBuffer(srcBuf, srcOffset, dstBuf, dstOffset, size);
      },
      finish(): GpuCommandBufferHandle {
        const handle = self.allocHandle<GpuCommandBufferHandle>();
        self.commandBuffers.set(handle, encoder.finish());
        return handle;
      },
    };
  }

  submit(commands: readonly GpuCommandBufferHandle[]): void {
    const batch: GPUCommandBuffer[] = [];
    for (let i = 0; i < commands.length; i++) {
      const h = commands[i]!;
      const cb = this.commandBuffers.get(h);
      if (!cb) throw new Error(`Unknown command buffer handle ${h}`);
      this.commandBuffers.delete(h);
      batch.push(cb);
    }
    this.device.queue.submit(batch);
  }

  present(): void {
    // Browser WebGPU presents automatically at end of animation frame.
  }

  resize(width: number, height: number): void {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    this.width = w;
    this.height = h;
    const canvas = (this.context as unknown as { canvas?: { width: number; height: number } })
      .canvas;
    if (canvas) {
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
    }
    this.configureCanvas();
  }

  destroy(): void {
    for (const buf of this.buffers.values()) buf.destroy();
    for (const tex of this.textures.values()) tex.destroy();
    this.buffers.clear();
    this.textures.clear();
    this.textureViews.clear();
    this.samplers.clear();
    this.shaders.clear();
    this.pipelines.clear();
    this.bindGroupLayouts.clear();
    this.bindGroups.clear();
    this.device.destroy();
  }
}

/**
 * Opens a WebGPU device that draws to `canvas`.
 * An `HTMLCanvasElement` is sized to its layout size first; an `OffscreenCanvas` is used at the size it has.
 */
export async function createWebGpuDevice(
  canvasOrOptions: HTMLCanvasElement | OffscreenCanvas | { canvas: HTMLCanvasElement | OffscreenCanvas },
): Promise<WebGpuDevice> {
  const canvas =
    'canvas' in canvasOrOptions ? canvasOrOptions.canvas : canvasOrOptions;
  if (typeof navigator === 'undefined' || !navigator.gpu) {
    throw new Error('WebGPU is not supported in this browser environment');
  }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) {
    throw new Error('Failed to acquire WebGPU adapter');
  }
  const device = await adapter.requestDevice();
  if ('clientWidth' in canvas) {
    const dpr = typeof window !== 'undefined' ? Math.min(2, window.devicePixelRatio || 1) : 1;
    const initW = Math.max(1, Math.round((canvas.clientWidth || canvas.width || 960) * dpr));
    const initH = Math.max(1, Math.round((canvas.clientHeight || canvas.height || 540) * dpr));
    if (canvas.width !== initW) canvas.width = initW;
    if (canvas.height !== initH) canvas.height = initH;
  }
  const context = canvas.getContext('webgpu');
  if (!context) {
    throw new Error('Failed to acquire WebGPU canvas context');
  }
  const preferredFormat = navigator.gpu.getPreferredCanvasFormat() as GpuTextureFormat;
  return new WebGpuDevice(device, context, preferredFormat, canvas.width, canvas.height);
}

// ---------------------------------------------------------------------------
// WebWindowSurface
// ---------------------------------------------------------------------------

/** How often a loop that keeps running behind a hidden page ticks. */
export const BACKGROUND_FRAME_MS = 33;

/** Calls `cb` every `intervalMs` from a worker's timer. Returns a function that stops it. */
function startWorkerTimer(intervalMs: number, cb: () => void): () => void {
  const url = URL.createObjectURL(new Blob([`setInterval(() => postMessage(0), ${intervalMs})`]));
  const worker = new Worker(url);
  worker.onmessage = cb;
  return () => {
    worker.terminate();
    URL.revokeObjectURL(url);
  };
}

export class WebWindowSurface implements WindowSurface {
  width: number;
  height: number;
  dpr: number;
  continuousPresent = false;
  /** Called after each frame of the loop. */
  afterFrame: (() => void) | null = null;
  private keepsRunning = false;
  private readonly backgroundListeners = new Set<() => void>();

  readonly canvas: HTMLCanvasElement;
  private readonly fullscreenElement: HTMLElement;
  private readonly resizeListeners = new Set<(size: WindowSize) => void>();
  private readonly stopWatchingSize: () => void;

  /** `fullscreenElement` is what goes fullscreen: the canvas, or an element around it that keeps the canvas's shape. */
  constructor(canvas: HTMLCanvasElement, fullscreenElement: HTMLElement = canvas) {
    this.canvas = canvas;
    this.fullscreenElement = fullscreenElement;
    this.dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    this.width = canvas.clientWidth || canvas.width || 1280;
    this.height = canvas.clientHeight || canvas.height || 720;
    this.syncCanvasBackingSize();

    if (typeof ResizeObserver !== 'undefined') {
      const syncSize = (): void => {
        this.dpr = window.devicePixelRatio || 1;
        this.width = Math.max(1, Math.floor(this.canvas.clientWidth));
        this.height = Math.max(1, Math.floor(this.canvas.clientHeight));
        this.syncCanvasBackingSize();
        const size: WindowSize = { width: this.width, height: this.height, dpr: this.dpr };
        for (const cb of this.resizeListeners) cb(size);
      };
      const observer = new ResizeObserver(syncSize);
      observer.observe(canvas);
      const stopWatchingPixelRatio = watchPixelRatio(syncSize);
      this.stopWatchingSize = () => {
        observer.disconnect();
        stopWatchingPixelRatio();
      };
    } else {
      this.stopWatchingSize = () => {};
    }
  }

  private syncCanvasBackingSize(): void {
    const targetW = Math.max(1, Math.round(this.width * this.dpr));
    const targetH = Math.max(1, Math.round(this.height * this.dpr));
    if (this.canvas.width !== targetW) this.canvas.width = targetW;
    if (this.canvas.height !== targetH) this.canvas.height = targetH;
  }

  setTitle(title: string): void {
    if (typeof document !== 'undefined') {
      document.title = title;
    }
  }

  getTitle(): string {
    return typeof document !== 'undefined' ? document.title : '';
  }

  setFullscreen(fullscreen: boolean): void {
    setElementFullscreen(this.fullscreenElement, fullscreen);
  }

  isFullscreen(): boolean {
    return typeof document !== 'undefined' && document.fullscreenElement === this.fullscreenElement;
  }

  onResize(cb: (size: WindowSize) => void): () => void {
    this.resizeListeners.add(cb);
    return () => {
      this.resizeListeners.delete(cb);
    };
  }

  requestFrame(cb: FrameCallback): number {
    return requestAnimationFrame(cb);
  }

  cancelFrame(id: number): void {
    cancelAnimationFrame(id);
  }

  get runInBackground(): boolean {
    return this.keepsRunning;
  }

  set runInBackground(on: boolean) {
    this.keepsRunning = on;
    for (const cb of this.backgroundListeners) cb();
  }

  startLoop(cb: FrameCallback): () => void {
    let active = true;
    let rafId = 0;
    const runFrame = (ts: number): void => {
      cb(ts);
      this.afterFrame?.();
    };
    const tick = (ts: number): void => {
      if (!active) return;
      runFrame(ts);
      if (active) {
        rafId = requestAnimationFrame(tick);
      }
    };
    rafId = requestAnimationFrame(tick);

    // A hidden page gets no animation frames, and its own timers slow down. The timers of its workers do not.
    let stopTimer: (() => void) | null = null;
    const syncTimer = (): void => {
      const needed = this.keepsRunning && document.hidden;
      if (needed && !stopTimer) stopTimer = startWorkerTimer(BACKGROUND_FRAME_MS, () => runFrame(performance.now()));
      if (needed || !stopTimer) return;
      stopTimer();
      stopTimer = null;
    };
    document.addEventListener('visibilitychange', syncTimer);
    this.backgroundListeners.add(syncTimer);
    syncTimer();

    return () => {
      active = false;
      cancelAnimationFrame(rafId);
      document.removeEventListener('visibilitychange', syncTimer);
      this.backgroundListeners.delete(syncTimer);
      stopTimer?.();
    };
  }

  destroy(): void {
    this.stopWatchingSize();
    this.resizeListeners.clear();
  }
}

// ---------------------------------------------------------------------------
// WebInputDevice
// ---------------------------------------------------------------------------

/** Tells whether a key event goes to a field the player types text into. */
function isEditableTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

/** Keys whose keyup macOS browsers still send while Cmd is held. */
const MODIFIER_KEY_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'CapsLock',
]);

/** What `getFrameEvents` calls the DOM touch events. A `touchmove` only updates `getTouches`. */
const TOUCH_EVENT_TYPES: Readonly<Record<string, 'touchStart' | 'touchEnd' | 'touchCancel'>> = {
  touchstart: 'touchStart',
  touchend: 'touchEnd',
  touchcancel: 'touchCancel',
};

export class WebInputDevice implements InputDevice {
  mouseX = 0;
  mouseY = 0;
  mouseDeltaX = 0;
  mouseDeltaY = 0;
  wheelDeltaX = 0;
  wheelDeltaY = 0;
  pointerLocked = false;

  private masked = false;
  private readonly canvas: HTMLCanvasElement;
  private readonly keys = new Set<KeyCode>();
  private readonly mouseButtons = new Set<number>();
  private readonly touches = new Map<number, TouchPoint>();
  private readonly touchMouse = new TouchMouse();
  private readonly gamepads: GamepadSnapshot[] = [];
  private readonly cleanups: Array<() => void> = [];
  private frameEvents: InputDeviceEvent[] = [];
  private browserDefaults: BrowserDefaultRules = {};
  private readonly textInput: CanvasTextInput;

  /** `onInput` runs after each DOM event the device has taken in, so a caller can pass the input on at once. */
  constructor(canvas: HTMLCanvasElement, onInput?: () => void) {
    this.canvas = canvas;
    this.textInput = new CanvasTextInput(canvas, (event) => {
      this.frameEvents.push(event);
      onInput?.();
    });
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    // Typing in a text field keeps its own Tab, Space and arrows even while the game takes them over.
    const preventTakenKey = (e: KeyboardEvent): void => {
      if (isEditableTarget(e.target)) return;
      if (matchesAnyKeyChord(this.browserDefaults.keys ?? [], e)) e.preventDefault();
    };
    const isMac = typeof navigator !== 'undefined' && navigator.platform.startsWith('Mac');
    const onKeyDown = (e: KeyboardEvent): void => {
      if (this.textInput.takesKey(e)) return;
      // Tab would leave the text field for another element of the page.
      if (this.textInput.isOpen && e.code === 'Tab') e.preventDefault();
      preventTakenKey(e);
      const code = e.code as KeyCode;
      this.keys.add(code);
      this.frameEvents.push({ type: 'keyDown', code, repeat: e.repeat });
    };
    // A key pressed while another window had focus, or released already with Cmd, has no press to end.
    const onKeyUp = (e: KeyboardEvent): void => {
      preventTakenKey(e);
      const code = e.code as KeyCode;
      if (!this.keys.delete(code)) return;
      this.frameEvents.push({ type: 'keyUp', code });
      // macOS browsers send no keyup for a key released while Cmd is held, so those keys end with Cmd.
      if (isMac && (code === 'MetaLeft' || code === 'MetaRight')) {
        this.releaseHeldKeys((held) => !MODIFIER_KEY_CODES.has(held));
      }
    };
    const onContextMenu = (e: MouseEvent): void => {
      if (this.browserDefaults.contextMenu) e.preventDefault();
    };
    // The page gets no keyup or mouseup for releases made while another window has focus.
    const onBlur = (): void => {
      this.releaseHeldKeys(() => true);
      for (const button of this.mouseButtons) {
        this.frameEvents.push({ type: 'mouseUp', button, x: this.mouseX, y: this.mouseY });
      }
      this.mouseButtons.clear();
      for (const { id, x, y } of this.touches.values()) {
        const event = { type: 'touchCancel', id, x, y } as const;
        this.frameEvents.push(event);
        this.touchMouse.translate(event);
      }
      this.touches.clear();
    };
    const onMouseMove = (e: MouseEvent): void => {
      const rect = this.canvas.getBoundingClientRect();
      this.mouseX = e.clientX - rect.left;
      this.mouseY = e.clientY - rect.top;
      this.mouseDeltaX += e.movementX;
      this.mouseDeltaY += e.movementY;
    };
    const pushMouseEvent = (type: 'mouseDown' | 'mouseUp', e: MouseEvent): void => {
      const rect = this.canvas.getBoundingClientRect();
      this.frameEvents.push({ type, button: e.button, x: e.clientX - rect.left, y: e.clientY - rect.top });
    };
    const onMouseDown = (e: MouseEvent): void => {
      // The game says when a text field is left. Its element would lose the focus to the page here.
      if (this.textInput.isOpen) e.preventDefault();
      this.mouseButtons.add(e.button);
      pushMouseEvent('mouseDown', e);
    };
    // Listens on the window so a release outside the canvas still ends the press; other releases are ignored.
    const onMouseUp = (e: MouseEvent): void => {
      if (!this.mouseButtons.delete(e.button)) return;
      pushMouseEvent('mouseUp', e);
    };
    const onWheel = (e: WheelEvent): void => {
      this.wheelDeltaX += e.deltaX;
      this.wheelDeltaY += e.deltaY;
    };
    const onPointerLockChange = (): void => {
      this.pointerLocked = document.pointerLockElement === this.canvas;
    };
    const updateTouches = (e: TouchEvent): void => {
      // The browser would report a tap as the mouse once more, and only after it is over.
      if (e.cancelable) e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      for (const touch of Array.from(e.changedTouches)) {
        // A finger that was cancelled when the page lost focus may still be down.
        if (e.type !== 'touchstart' && !this.touches.has(touch.identifier)) continue;
        const point: TouchPoint = {
          id: touch.identifier,
          x: touch.clientX - rect.left,
          y: touch.clientY - rect.top,
          pressure: touch.force || 1,
        };
        if (e.type === 'touchstart' || e.type === 'touchmove') this.touches.set(point.id, point);
        else this.touches.delete(point.id);
        const type = TOUCH_EVENT_TYPES[e.type];
        const event = type && { type, id: point.id, x: point.x, y: point.y };
        const wasMouse = this.touchMouse.isFinger(point.id);
        const mouseEvent = event && this.touchMouse.translate(event);
        if (event) this.frameEvents.push(event);
        if (mouseEvent) {
          this.frameEvents.push(mouseEvent);
          if (mouseEvent.type === 'mouseDown') this.mouseButtons.add(mouseEvent.button);
          else this.mouseButtons.delete(mouseEvent.button);
        }
        if (wasMouse || mouseEvent) {
          this.mouseX = point.x;
          this.mouseY = point.y;
        }
      }
    };

    const listen = <E extends Event>(
      target: EventTarget,
      type: string,
      handler: (e: E) => void,
      options?: AddEventListenerOptions,
    ): void => {
      const listener = (e: Event): void => {
        handler(e as E);
        onInput?.();
      };
      target.addEventListener(type, listener, options);
      this.cleanups.push(() => target.removeEventListener(type, listener));
    };
    listen(window, 'keydown', onKeyDown);
    listen(window, 'keyup', onKeyUp);
    listen(window, 'blur', onBlur);
    listen(canvas, 'mousemove', onMouseMove);
    listen(canvas, 'mousedown', onMouseDown);
    listen(window, 'mouseup', onMouseUp);
    listen(canvas, 'contextmenu', onContextMenu);
    listen(canvas, 'wheel', onWheel, { passive: true });
    listen(document, 'pointerlockchange', onPointerLockChange);
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
      listen(canvas, type, updateTouches, { passive: false });
    }
  }

  isKeyDown(code: KeyCode): boolean {
    if (this.masked) return false;
    return this.keys.has(code);
  }

  getPressedKeys(): readonly KeyCode[] {
    if (this.masked) return [];
    return Array.from(this.keys);
  }

  isMouseButtonDown(button: number): boolean {
    if (this.masked) return false;
    return this.mouseButtons.has(button);
  }

  /** Releases the held keys that `shouldRelease` picks and records a `keyUp` for each. */
  private releaseHeldKeys(shouldRelease: (code: KeyCode) => boolean): void {
    for (const code of this.keys) {
      if (!shouldRelease(code)) continue;
      this.keys.delete(code);
      this.frameEvents.push({ type: 'keyUp', code });
    }
  }

  requestPointerLock(): void {
    // The browser refuses without a recent user gesture or right after leaving the lock; `pointerLocked` stays false.
    this.canvas.requestPointerLock?.()?.catch((error: unknown) => {
      console.warn('[periberri] pointer lock was refused', error);
    });
  }

  exitPointerLock(): void {
    if (typeof document !== 'undefined') {
      document.exitPointerLock?.();
    }
  }

  getGamepads(): readonly GamepadSnapshot[] {
    if (this.masked) return [];
    return this.gamepads;
  }

  getTouches(): readonly TouchPoint[] {
    if (this.masked) return [];
    return Array.from(this.touches.values());
  }

  getFrameEvents(): readonly InputDeviceEvent[] {
    if (this.masked) return [];
    return this.frameEvents;
  }

  preventBrowserDefaults(rules: BrowserDefaultRules): void {
    this.browserDefaults = rules;
  }

  setTouchAreas(areas: readonly TouchArea[]): void {
    this.touchMouse.setAreas(areas);
  }

  setTextInput(field: TextInputField | null): void {
    this.textInput.set(field);
  }

  setMasked(masked: boolean): void {
    this.masked = masked;
  }

  isMasked(): boolean {
    return this.masked;
  }

  poll(): void {
    if (typeof navigator === 'undefined' || !navigator.getGamepads) return;
    const raw = navigator.getGamepads();
    this.gamepads.length = 0;
    for (let i = 0; i < raw.length; i++) {
      const gp = raw[i];
      if (!gp) continue;
      const axes = new Float32Array(gp.axes.length);
      for (let a = 0; a < gp.axes.length; a++) axes[a] = gp.axes[a] ?? 0;
      const buttons = new Uint8Array(gp.buttons.length);
      for (let b = 0; b < gp.buttons.length; b++) buttons[b] = gp.buttons[b]?.pressed ? 1 : 0;
      this.gamepads.push({
        index: gp.index,
        id: gp.id,
        connected: gp.connected,
        axes,
        buttons,
      });
    }
  }

  endFrame(): void {
    this.mouseDeltaX = 0;
    this.mouseDeltaY = 0;
    this.wheelDeltaX = 0;
    this.wheelDeltaY = 0;
    this.frameEvents = [];
  }

  destroy(): void {
    this.frameEvents = [];
    for (let i = 0; i < this.cleanups.length; i++) {
      this.cleanups[i]!();
    }
    this.cleanups.length = 0;
    this.keys.clear();
    this.mouseButtons.clear();
    this.touches.clear();
  }
}

// ---------------------------------------------------------------------------
// WebWorkerPool (IN_FLIGHT = 2 Transferable ping-pong)
// ---------------------------------------------------------------------------

export class WebWorkerPool implements WorkerPool {
  readonly inFlightLimit: number;
  readonly bufferByteLength: number;

  private readonly worker: Worker;
  private readonly freeBuffers: ArrayBuffer[] = [];
  private readonly responses: WorkerResponse[] = [];
  private readonly drained: WorkerResponse[] = [];
  private nextJobId = 1;
  private inFlight = 0;

  constructor(
    scriptUrl: string | URL,
    bufferByteLength = 64 * 1024,
    inFlightLimit = WORKER_IN_FLIGHT,
  ) {
    this.bufferByteLength = bufferByteLength;
    this.inFlightLimit = inFlightLimit;
    this.worker = new Worker(scriptUrl, { type: 'module' });
    for (let i = 0; i < inFlightLimit; i++) {
      this.freeBuffers.push(new ArrayBuffer(bufferByteLength));
    }
    this.worker.onmessage = (ev: MessageEvent<{ jobId: number; buffer: ArrayBuffer; byteLength: number }>) => {
      const msg = ev.data;
      this.responses.push({
        jobId: msg.jobId,
        buffer: msg.buffer,
        byteLength: msg.byteLength,
      });
    };
  }

  get pendingCount(): number {
    return this.inFlight;
  }

  acquireBuffer(): ArrayBuffer | null {
    return this.freeBuffers.pop() ?? null;
  }

  submit(buffer: ArrayBuffer, byteLength: number): number {
    if (this.inFlight >= this.inFlightLimit) {
      throw new Error(`WebWorkerPool IN_FLIGHT limit (${this.inFlightLimit}) exceeded`);
    }
    const jobId = this.nextJobId++;
    this.inFlight += 1;
    this.worker.postMessage({ jobId, buffer, byteLength }, [buffer]);
    return jobId;
  }

  pollResponses(): readonly WorkerResponse[] {
    this.drained.length = 0;
    for (let i = 0; i < this.responses.length; i++) {
      this.drained.push(this.responses[i]!);
    }
    this.responses.length = 0;
    this.inFlight -= this.drained.length;
    return this.drained;
  }

  releaseBuffer(buffer: ArrayBuffer): void {
    if (this.freeBuffers.length < this.inFlightLimit) {
      this.freeBuffers.push(buffer);
    }
  }

  destroy(): void {
    this.worker.terminate();
    this.freeBuffers.length = 0;
    this.responses.length = 0;
    this.drained.length = 0;
    this.inFlight = 0;
  }
}

// ---------------------------------------------------------------------------
// WebNetTransport (fetch, WebSocket, BroadcastChannel PeerChannel, WebRTC PeerConnection)
// ---------------------------------------------------------------------------

class BrowserWebSocketChannel implements WebSocketChannel {
  readonly url: string;
  private readonly ws: WebSocket;
  private readonly openListeners = new Set<() => void>();
  private readonly messageListeners = new Set<(data: Uint8Array | string) => void>();
  private readonly closeListeners = new Set<(code: number, reason: string) => void>();
  private readonly errorListeners = new Set<(error: Error) => void>();

  constructor(url: string, protocols?: string[]) {
    this.url = url;
    this.ws = protocols ? new WebSocket(url, protocols) : new WebSocket(url);
    this.ws.binaryType = 'arraybuffer';

    this.ws.onopen = () => {
      for (const cb of this.openListeners) cb();
    };
    this.ws.onmessage = (ev: MessageEvent) => {
      const payload =
        ev.data instanceof ArrayBuffer ? new Uint8Array(ev.data) : String(ev.data);
      for (const cb of this.messageListeners) cb(payload);
    };
    this.ws.onclose = (ev: CloseEvent) => {
      for (const cb of this.closeListeners) cb(ev.code, ev.reason);
    };
    this.ws.onerror = () => {
      const err = new Error(`WebSocket error on ${url}`);
      for (const cb of this.errorListeners) cb(err);
    };
  }

  get readyState(): WebSocketReadyState {
    switch (this.ws.readyState) {
      case WebSocket.CONNECTING:
        return 'connecting';
      case WebSocket.OPEN:
        return 'open';
      case WebSocket.CLOSING:
        return 'closing';
      default:
        return 'closed';
    }
  }

  send(data: Uint8Array | string): void {
    this.ws.send(typeof data === 'string' ? data : toBufferSource(data));
  }

  onOpen(cb: () => void): () => void {
    this.openListeners.add(cb);
    return () => this.openListeners.delete(cb);
  }

  onMessage(cb: (data: Uint8Array | string) => void): () => void {
    this.messageListeners.add(cb);
    return () => this.messageListeners.delete(cb);
  }

  onClose(cb: (code: number, reason: string) => void): () => void {
    this.closeListeners.add(cb);
    return () => this.closeListeners.delete(cb);
  }

  onError(cb: (error: Error) => void): () => void {
    this.errorListeners.add(cb);
    return () => this.errorListeners.delete(cb);
  }

  close(code?: number, reason?: string): void {
    this.ws.close(code, reason);
  }
}

class WebBroadcastPeerChannel implements PeerChannel {
  readonly localPeerId: string;
  private readonly bc: BroadcastChannel | null;
  private readonly inbox: PeerPacket[] = [];
  private readonly listeners = new Set<(packet: PeerPacket) => void>();

  constructor(localPeerId: string, roomName = 'periberri-mesh') {
    this.localPeerId = localPeerId;
    if (typeof BroadcastChannel !== 'undefined') {
      this.bc = new BroadcastChannel(roomName);
      this.bc.onmessage = (
        ev: MessageEvent<{ from: string; to: string | null; channel: ReliabilityMode; data: Uint8Array }>,
      ) => {
        const msg = ev.data;
        if (!msg || msg.from === this.localPeerId) return;
        if (msg.to !== null && msg.to !== this.localPeerId) return;
        const pkt: PeerPacket = {
          peerId: msg.from,
          channel: msg.channel,
          data: new Uint8Array(msg.data),
        };
        this.inbox.push(pkt);
        for (const cb of this.listeners) cb(pkt);
      };
    } else {
      this.bc = null;
    }
  }

  send(peerId: string, data: Uint8Array, channel: ReliabilityMode): void {
    this.bc?.postMessage({ from: this.localPeerId, to: peerId, channel, data: data.slice() });
  }

  broadcast(data: Uint8Array, channel: ReliabilityMode): void {
    this.bc?.postMessage({ from: this.localPeerId, to: null, channel, data: data.slice() });
  }

  poll(): readonly PeerPacket[] {
    if (this.inbox.length === 0) return [];
    const out = this.inbox.slice();
    this.inbox.length = 0;
    return out;
  }

  onPacket(cb: (packet: PeerPacket) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  close(): void {
    this.bc?.close();
    this.inbox.length = 0;
    this.listeners.clear();
  }
}

const RTC_CHANNELS = {
  reliable: { ordered: true },
  unreliable: { ordered: false, maxRetransmits: 0 },
} satisfies Record<ReliabilityMode, RTCDataChannelInit>;
const RTC_CHANNEL_COUNT = Object.keys(RTC_CHANNELS).length;

const MDNS_HOST = /\S+\.local(?= )/;
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Browsers hide local addresses behind mDNS names, and resolving them fails on machines where the browser
 * lacks local-network access. A page served from loopback only meets peers on the same machine,
 * so the name can be replaced by the loopback address.
 */
const reachableCandidate = (ice: RTCIceCandidateInit): RTCIceCandidateInit =>
  LOOPBACK_HOSTS.includes(location.hostname)
    ? { ...ice, candidate: ice.candidate?.replace(MDNS_HOST, '127.0.0.1') }
    : ice;

class WebRtcPeerConnection implements PeerConnection {
  private readonly pc: RTCPeerConnection;
  private readonly channels = new Map<ReliabilityMode, RTCDataChannel>();
  private readonly pendingIce: RTCIceCandidateInit[] = [];
  private readonly options: PeerConnectionOptions;
  private openCount = 0;
  private closed = false;
  /** Signals are taken in one at a time, in the order they came. */
  private handshake: Promise<void> = Promise.resolve();

  constructor(options: PeerConnectionOptions) {
    this.options = options;
    this.pc = new RTCPeerConnection({
      iceServers: options.iceServers.map(({ urls, ...rest }) => ({ ...rest, urls: typeof urls === 'string' ? urls : [...urls] })),
    });
    this.pc.onicecandidate = (e) => {
      if (e.candidate) options.sendSignal({ ice: e.candidate.toJSON() });
    };
    this.pc.onconnectionstatechange = () => {
      if (this.pc.connectionState === 'failed' || this.pc.connectionState === 'closed') this.close();
    };
    this.pc.ondatachannel = (e) => this.adopt(e.channel);
    if (!options.initiator) return;

    for (const [name, init] of Object.entries(RTC_CHANNELS)) this.adopt(this.pc.createDataChannel(name, init));
    this.proceed(() => this.describe());
  }

  handleSignal(signal: PeerSignal): void {
    this.proceed(() => this.take(signal));
  }

  send(data: Uint8Array, channel: ReliabilityMode): void {
    const rtc = this.channels.get(channel);
    if (rtc?.readyState === 'open') rtc.send(toBufferSource(data));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.pc.close();
    this.options.onClose();
  }

  /** Runs the next step of the handshake. A step that fails leaves no way to connect. */
  private proceed(step: () => Promise<void>): void {
    this.handshake = this.handshake.then(() => (this.closed ? undefined : step())).catch(() => this.close());
  }

  private async take(signal: PeerSignal): Promise<void> {
    if ('ice' in signal) {
      // Candidates can arrive before the description they belong to.
      const ice = reachableCandidate(signal.ice);
      if (this.pc.remoteDescription) await this.pc.addIceCandidate(ice);
      else this.pendingIce.push(ice);
      return;
    }
    await this.pc.setRemoteDescription(signal.sdp);
    for (const candidate of this.pendingIce.splice(0)) await this.pc.addIceCandidate(candidate);
    if (signal.sdp.type === 'offer') await this.describe();
  }

  private async describe(): Promise<void> {
    await this.pc.setLocalDescription();
    if (this.pc.localDescription) this.options.sendSignal({ sdp: this.pc.localDescription.toJSON() });
  }

  private adopt(channel: RTCDataChannel): void {
    const name: ReliabilityMode = channel.label === 'unreliable' ? 'unreliable' : 'reliable';
    channel.binaryType = 'arraybuffer';
    this.channels.set(name, channel);
    channel.onopen = () => {
      if (++this.openCount === RTC_CHANNEL_COUNT) this.options.onOpen();
    };
    channel.onclose = () => this.close();
    channel.onmessage = (e: MessageEvent) => {
      if (e.data instanceof ArrayBuffer) this.options.onMessage(new Uint8Array(e.data), name);
    };
  }
}

export class WebNetTransport implements NetTransport {
  fetch(input: RequestInfo, init?: HttpRequestInit): Promise<HttpResponse> {
    return fetchWithPlatform(input, init);
  }

  connectWebSocket(url: string, protocols?: string[]): WebSocketChannel {
    return new BrowserWebSocketChannel(url, protocols);
  }

  createPeerChannel(localPeerId: string): PeerChannel {
    return new WebBroadcastPeerChannel(localPeerId);
  }

  connectPeer(options: PeerConnectionOptions): PeerConnection {
    return new WebRtcPeerConnection(options);
  }
}

// ---------------------------------------------------------------------------
// WebAssetStorage (fetch for .pak + IndexedDB for .psav saves)
// ---------------------------------------------------------------------------

export class WebAssetStorage implements AssetStorage {
  private readonly baseUrl: string;
  private readonly dbName: string;
  private readonly storeName = 'saves';
  private dbPromise: Promise<IDBDatabase> | null = null;
  private readonly pageUrl: string | undefined;
  private readonly pakParts: number | undefined;

  /**
   * `pageUrl` is the page relative URLs resolve against.
   * Leave it out where the page is the base already; a worker passes it because its own script is its base.
   * With `pakParts`, each `.pak` is served as that many files, `<name>.0` and so on, for a server that limits their size.
   */
  constructor(baseUrl = '', dbName = 'periberri-saves', pageUrl?: string, pakParts?: number) {
    this.baseUrl = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
    this.dbName = dbName;
    this.pageUrl = pageUrl;
    this.pakParts = pakParts;
  }

  private resolveUrl(path: string): string {
    const joined =
      !this.baseUrl ? path : path.startsWith('/') ? `${this.baseUrl}${path}` : `${this.baseUrl}/${path}`;
    return this.pageUrl === undefined ? joined : new URL(joined, this.pageUrl).href;
  }

  private openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(this.dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(this.storeName)) {
          db.createObjectStore(this.storeName);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
    });
    return this.dbPromise;
  }

  async readPak(path: string): Promise<Uint8Array> {
    if (this.pakParts === undefined) return this.fetchFile(path);
    const parts = await Promise.all(Array.from({ length: this.pakParts }, (_, i) => this.fetchFile(`${path}.${i}`)));
    const pak = new Uint8Array(parts.reduce((size, part) => size + part.byteLength, 0));
    let offset = 0;
    for (const part of parts) {
      pak.set(part, offset);
      offset += part.byteLength;
    }
    return pak;
  }

  private async fetchFile(path: string): Promise<Uint8Array> {
    const res = await globalThis.fetch(this.resolveUrl(path));
    if (!res.ok) {
      throw new Error(`Failed to fetch pak "${path}": HTTP ${res.status}`);
    }
    return new Uint8Array(await res.arrayBuffer());
  }

  async readPakRange(path: string, offset: number, length: number): Promise<Uint8Array> {
    const end = offset + length - 1;
    const res = await globalThis.fetch(this.resolveUrl(path), {
      headers: { Range: `bytes=${offset}-${end}` },
    });
    if (!res.ok) {
      throw new Error(`Failed to fetch pak range "${path}" [${offset}..${end}]: HTTP ${res.status}`);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    // If server ignored Range and returned full resource (200), slice locally.
    if (res.status === 200) {
      return bytes.slice(offset, offset + length);
    }
    return bytes;
  }

  async writeSave(slot: string, data: Uint8Array): Promise<void> {
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(this.storeName, 'readwrite');
      tx.objectStore(this.storeName).put(data.slice(), slot);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error(`Failed to write save "${slot}"`));
    });
  }

  async readSave(slot: string): Promise<Uint8Array | null> {
    const db = await this.openDb();
    return await new Promise<Uint8Array | null>((resolve, reject) => {
      const tx = db.transaction(this.storeName, 'readonly');
      const req = tx.objectStore(this.storeName).get(slot);
      req.onsuccess = () => {
        const val = req.result;
        if (val instanceof Uint8Array) resolve(val.slice());
        else if (val instanceof ArrayBuffer) resolve(new Uint8Array(val));
        else resolve(null);
      };
      req.onerror = () => reject(req.error ?? new Error(`Failed to read save "${slot}"`));
    });
  }

  async deleteSave(slot: string): Promise<void> {
    const db = await this.openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(this.storeName, 'readwrite');
      tx.objectStore(this.storeName).delete(slot);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error(`Failed to delete save "${slot}"`));
    });
  }

  async listSaves(): Promise<string[]> {
    const db = await this.openDb();
    return await new Promise<string[]>((resolve, reject) => {
      const tx = db.transaction(this.storeName, 'readonly');
      const req = tx.objectStore(this.storeName).getAllKeys();
      req.onsuccess = () => {
        resolve((req.result as string[]).map(String).sort());
      };
      req.onerror = () => reject(req.error ?? new Error('Failed to list saves'));
    });
  }
}

const webPage: GamePage = {
  get url() {
    return location.href;
  },
  get origin() {
    return location.origin;
  },
  getQuery: (name) => new URLSearchParams(location.search).get(name),
  get fragment() {
    return location.hash.slice(1);
  },
  set fragment(fragment) {
    history.replaceState(null, '', `#${fragment}`);
  },
  copyUrl: () => navigator.clipboard.writeText(location.href),
};

export interface WebHalOptions {
  readonly assetBaseUrl?: string;
  readonly saveDbName?: string;
  /** Into how many files each `.pak` is split. Leave it out for whole ones. */
  readonly pakParts?: number;
  /** What goes fullscreen, such as an element that places the canvas between bars. Leave it out for the canvas itself. */
  readonly fullscreenElement?: HTMLElement;
}

export async function createWebHal(
  canvas: HTMLCanvasElement,
  options?: WebHalOptions,
): Promise<HalBundle> {
  const gpu = await createWebGpuDevice(canvas);
  const windowSurface = new WebWindowSurface(canvas, options?.fullscreenElement);
  const input = new WebInputDevice(canvas);
  const audio = new WebAudioSink();
  windowSurface.afterFrame = () => audio.endFrame();
  const net = new WebNetTransport();
  const storage = new WebAssetStorage(options?.assetBaseUrl, options?.saveDbName, undefined, options?.pakParts);

  const unsubResize = windowSurface.onResize(({ width, height, dpr }) => {
    gpu.resize(Math.max(1, Math.round(width * dpr)), Math.max(1, Math.round(height * dpr)));
  });

  return {
    gpu,
    window: windowSurface,
    input,
    audio,
    net,
    storage,
    page: webPage,
    processorCount: navigator.hardwareConcurrency,
    createWorkerPool(handler: InlineWorkerHandler, bufferByteLength?: number): WorkerPool {
      return new InlineWorkerPool(handler, bufferByteLength);
    },
    destroy(): void {
      unsubResize();
      audio.destroy();
      input.destroy();
      windowSurface.destroy();
      gpu.destroy();
    },
  };
}

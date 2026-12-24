/**
 * WebGPU-aligned GPU Device HAL + HeadlessGpuDevice for deterministic Node/CI testing.
 */

export type GpuBufferHandle = number & { readonly __brand: 'GpuBufferHandle' };
export type GpuTextureHandle = number & { readonly __brand: 'GpuTextureHandle' };
export type GpuSamplerHandle = number & { readonly __brand: 'GpuSamplerHandle' };
export type GpuShaderHandle = number & { readonly __brand: 'GpuShaderHandle' };
export type GpuBindGroupLayoutHandle = number & { readonly __brand: 'GpuBindGroupLayoutHandle' };
export type GpuBindGroupHandle = number & { readonly __brand: 'GpuBindGroupHandle' };
export type GpuPipelineHandle = number & { readonly __brand: 'GpuPipelineHandle' };
export type GpuCommandBufferHandle = number & { readonly __brand: 'GpuCommandBufferHandle' };

/** Matches standard WebGPU GPUBufferUsage bitflags. */
export const GpuBufferUsage = {
  MAP_READ: 0x0001,
  MAP_WRITE: 0x0002,
  COPY_SRC: 0x0004,
  COPY_DST: 0x0008,
  INDEX: 0x0010,
  VERTEX: 0x0020,
  UNIFORM: 0x0040,
  STORAGE: 0x0080,
  INDIRECT: 0x0100,
} as const;

/** Matches standard WebGPU GPUTextureUsage bitflags. */
export const GpuTextureUsage = {
  COPY_SRC: 0x01,
  COPY_DST: 0x02,
  TEXTURE_BINDING: 0x04,
  STORAGE_BINDING: 0x08,
  RENDER_ATTACHMENT: 0x10,
} as const;

/** Matches standard WebGPU GPUShaderStage bitflags. */
export const GpuShaderStage = {
  VERTEX: 0x1,
  FRAGMENT: 0x2,
} as const;

/** Matches standard WebGPU GPUColorWrite bitflags. */
export const GpuColorWrite = {
  RED: 0x1,
  GREEN: 0x2,
  BLUE: 0x4,
  ALPHA: 0x8,
  ALL: 0xf,
} as const;

export type GpuTextureFormat =
  | 'rgba8unorm'
  | 'rgba8unorm-srgb'
  | 'bgra8unorm'
  | 'bgra8unorm-srgb'
  | 'r8unorm'
  | 'rg8unorm'
  | 'rgba16float'
  | 'depth24plus'
  | 'depth24plus-stencil8'
  | 'depth32float';

export type GpuVertexFormat =
  | 'float32'
  | 'float32x2'
  | 'float32x3'
  | 'float32x4'
  | 'uint32'
  | 'uint32x2'
  | 'uint32x3'
  | 'uint32x4'
  | 'sint32'
  | 'unorm8x4';

export type GpuPrimitiveTopology = 'triangle-list' | 'triangle-strip' | 'line-list' | 'point-list';
export type GpuCullMode = 'none' | 'front' | 'back';
export type GpuCompareFunction = 'never' | 'less' | 'equal' | 'less-equal' | 'greater' | 'not-equal' | 'greater-equal' | 'always';
export type GpuIndexFormat = 'uint16' | 'uint32';

export interface GpuBufferDesc {
  readonly label?: string;
  readonly size: number;
  readonly usage: number;
}

export interface GpuTextureDesc {
  readonly label?: string;
  readonly width: number;
  readonly height: number;
  readonly depthOrArrayLayers?: number;
  readonly mipLevelCount?: number;
  /** 1 (default) or 4. A multisampled texture can only be a render attachment. */
  readonly sampleCount?: number;
  readonly format: GpuTextureFormat;
  readonly usage: number;
}

export interface GpuSamplerDesc {
  readonly label?: string;
  readonly magFilter?: 'nearest' | 'linear';
  readonly minFilter?: 'nearest' | 'linear';
  readonly mipmapFilter?: 'nearest' | 'linear';
  readonly addressModeU?: 'clamp-to-edge' | 'repeat' | 'mirror-repeat';
  readonly addressModeV?: 'clamp-to-edge' | 'repeat' | 'mirror-repeat';
}

export interface GpuShaderDesc {
  readonly label?: string;
  readonly code: string;
}

export interface GpuVertexAttribute {
  readonly shaderLocation: number;
  readonly offset: number;
  readonly format: GpuVertexFormat;
}

export interface GpuVertexBufferLayout {
  readonly arrayStride: number;
  readonly stepMode?: 'vertex' | 'instance';
  readonly attributes: readonly GpuVertexAttribute[];
}

export interface GpuBlendComponent {
  readonly operation?: 'add' | 'subtract' | 'reverse-subtract' | 'min' | 'max';
  readonly srcFactor?:
    | 'zero'
    | 'one'
    | 'src'
    | 'one-minus-src'
    | 'src-alpha'
    | 'one-minus-src-alpha'
    | 'dst'
    | 'one-minus-dst'
    | 'dst-alpha'
    | 'one-minus-dst-alpha';
  readonly dstFactor?:
    | 'zero'
    | 'one'
    | 'src'
    | 'one-minus-src'
    | 'src-alpha'
    | 'one-minus-src-alpha'
    | 'dst'
    | 'one-minus-dst'
    | 'dst-alpha'
    | 'one-minus-dst-alpha';
}

export interface GpuBlendState {
  readonly color: GpuBlendComponent;
  readonly alpha: GpuBlendComponent;
}

export type GpuStencilOperation =
  | 'keep'
  | 'zero'
  | 'replace'
  | 'invert'
  | 'increment-clamp'
  | 'decrement-clamp'
  | 'increment-wrap'
  | 'decrement-wrap';

/** Stencil test applied to both front and back faces. The reference value is always 0. */
export interface GpuStencilState {
  readonly compare?: GpuCompareFunction;
  readonly failOp?: GpuStencilOperation;
  readonly depthFailOp?: GpuStencilOperation;
  readonly passOp?: GpuStencilOperation;
}

export interface GpuBindGroupLayoutEntry {
  readonly binding: number;
  /** `GpuShaderStage` bitflags. */
  readonly visibility: number;
  /** `texture` is a filterable float `texture_2d`; `sampler` is a filtering sampler. */
  readonly type: 'uniform' | 'read-only-storage' | 'texture' | 'sampler';
  /** Buffers only: the offset is supplied per `setBindGroup` call. */
  readonly hasDynamicOffset?: boolean;
}

export interface GpuBindGroupLayoutDesc {
  readonly label?: string;
  readonly entries: readonly GpuBindGroupLayoutEntry[];
}

export interface GpuPipelineDesc {
  readonly label?: string;
  readonly shader: GpuShaderHandle;
  readonly vertexEntryPoint?: string;
  readonly fragmentEntryPoint?: string;
  readonly vertexBuffers?: readonly GpuVertexBufferLayout[];
  readonly topology?: GpuPrimitiveTopology;
  readonly cullMode?: GpuCullMode;
  readonly colorFormat?: GpuTextureFormat;
  readonly blend?: GpuBlendState;
  /** `GpuColorWrite` bitflags. Defaults to `ALL`. */
  readonly colorWriteMask?: number;
  readonly depthFormat?: GpuTextureFormat;
  readonly depthWriteEnabled?: boolean;
  readonly depthCompare?: GpuCompareFunction;
  /** Constant depth bias in depth-buffer units. Must be an integer, and 0 for line topologies. */
  readonly depthBias?: number;
  readonly depthBiasSlopeScale?: number;
  /** Requires a `depthFormat` with a stencil aspect. */
  readonly stencil?: GpuStencilState;
  /** Must equal the `sampleCount` of every attachment of the render pass. Defaults to 1. */
  readonly sampleCount?: number;
  /**
   * Layouts of bind groups 0..n. Bind groups created from one of these layouts work with every
   * pipeline that lists it. When omitted, layouts are inferred from the shader and each bind group
   * only works with the pipeline it was created from.
   */
  readonly bindGroupLayouts?: readonly GpuBindGroupLayoutHandle[];
}

export type GpuBindGroupResource =
  | { readonly type: 'buffer'; readonly buffer: GpuBufferHandle; readonly offset?: number; readonly size?: number }
  | { readonly type: 'texture'; readonly texture: GpuTextureHandle }
  | { readonly type: 'sampler'; readonly sampler: GpuSamplerHandle };

export interface GpuBindGroupEntry {
  readonly binding: number;
  readonly resource: GpuBindGroupResource;
}

interface GpuBindGroupDescBase {
  readonly label?: string;
  readonly entries: readonly GpuBindGroupEntry[];
}

/** A bind group takes its layout either from a pipeline's inferred layout or from an explicit one. */
export type GpuBindGroupDesc = GpuBindGroupDescBase &
  (
    | { readonly pipeline: GpuPipelineHandle; readonly groupIndex?: number; readonly layout?: undefined }
    | { readonly layout: GpuBindGroupLayoutHandle; readonly pipeline?: undefined; readonly groupIndex?: undefined }
  );

export interface GpuColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

export interface RenderPassColorAttachment {
  readonly texture: GpuTextureHandle;
  readonly loadOp: 'load' | 'clear';
  readonly storeOp: 'store' | 'discard';
  readonly clearValue?: GpuColor;
  /** Single-sample texture that receives the resolved color of a multisampled `texture`. */
  readonly resolveTarget?: GpuTextureHandle;
}

export interface RenderPassDepthStencilAttachment {
  readonly texture: GpuTextureHandle;
  readonly depthLoadOp?: 'load' | 'clear';
  readonly depthStoreOp?: 'store' | 'discard';
  readonly depthClearValue?: number;
  /** Stencil fields apply only when `texture` has a stencil aspect. Defaults: `clear`, `store`, 0. */
  readonly stencilLoadOp?: 'load' | 'clear';
  readonly stencilStoreOp?: 'store' | 'discard';
  readonly stencilClearValue?: number;
}

export interface RenderPassDesc {
  readonly label?: string;
  readonly colorAttachments: readonly RenderPassColorAttachment[];
  readonly depthStencilAttachment?: RenderPassDepthStencilAttachment;
}

export interface GpuRenderPassEncoder {
  setPipeline(pipeline: GpuPipelineHandle): void;
  /** `dynamicOffsets` has one 256-byte-aligned offset per `hasDynamicOffset` binding, in binding order. */
  setBindGroup(index: number, bindGroup: GpuBindGroupHandle, dynamicOffsets?: readonly number[]): void;
  setVertexBuffer(slot: number, buffer: GpuBufferHandle, offset?: number): void;
  setIndexBuffer(buffer: GpuBufferHandle, format: GpuIndexFormat, offset?: number): void;
  setViewport(x: number, y: number, width: number, height: number, minDepth?: number, maxDepth?: number): void;
  setScissorRect(x: number, y: number, width: number, height: number): void;
  draw(vertexCount: number, instanceCount?: number, firstVertex?: number, firstInstance?: number): void;
  drawIndexed(
    indexCount: number,
    instanceCount?: number,
    firstIndex?: number,
    baseVertex?: number,
    firstInstance?: number,
  ): void;
  end(): void;
}

export interface GpuCommandEncoder {
  beginRenderPass(desc: RenderPassDesc): GpuRenderPassEncoder;
  copyBufferToBuffer(
    src: GpuBufferHandle,
    srcOffset: number,
    dst: GpuBufferHandle,
    dstOffset: number,
    size: number,
  ): void;
  finish(): GpuCommandBufferHandle;
}

/**
 * The GPU behind every platform.
 *
 * Commands name their resources by handle and are only carried out by `submit`. So a bind group, buffer or texture has
 * to live until the commands that use it were submitted, and may be destroyed right after. `HeadlessGpuDevice` checks
 * this for bind groups and vertex and index buffers.
 */
export interface GpuDevice {
  readonly backend: 'webgpu' | 'wgpu-native' | 'headless';
  readonly preferredFormat: GpuTextureFormat;
  readonly width: number;
  readonly height: number;

  createBuffer(desc: GpuBufferDesc): GpuBufferHandle;
  writeBuffer(handle: GpuBufferHandle, data: ArrayBufferView | ArrayBuffer, offset?: number): void;
  destroyBuffer(handle: GpuBufferHandle): void;

  createTexture(desc: GpuTextureDesc): GpuTextureHandle;
  writeTexture(
    handle: GpuTextureHandle,
    data: ArrayBufferView | ArrayBuffer,
    width: number,
    height: number,
    bytesPerRow?: number,
    mipLevel?: number,
  ): void;
  destroyTexture(handle: GpuTextureHandle): void;

  createSampler(desc?: GpuSamplerDesc): GpuSamplerHandle;
  destroySampler(handle: GpuSamplerHandle): void;

  createShaderModule(desc: GpuShaderDesc): GpuShaderHandle;
  createRenderPipeline(desc: GpuPipelineDesc): GpuPipelineHandle;
  createBindGroupLayout(desc: GpuBindGroupLayoutDesc): GpuBindGroupLayoutHandle;
  createBindGroup(desc: GpuBindGroupDesc): GpuBindGroupHandle;
  destroyBindGroup(handle: GpuBindGroupHandle): void;

  getCurrentTexture(): GpuTextureHandle;
  createCommandEncoder(): GpuCommandEncoder;
  submit(commands: readonly GpuCommandBufferHandle[]): void;
  present(): void;
  resize(width: number, height: number): void;
  destroy(): void;
}

// ---------------------------------------------------------------------------
// HeadlessGpuDevice (in-memory command & resource recorder for testing)
// ---------------------------------------------------------------------------

export type RecordedGpuCommand =
  | { readonly op: 'beginRenderPass'; readonly desc: RenderPassDesc }
  | { readonly op: 'setPipeline'; readonly pipeline: GpuPipelineHandle }
  | { readonly op: 'setBindGroup'; readonly index: number; readonly bindGroup: GpuBindGroupHandle; readonly dynamicOffsets: readonly number[] }
  | { readonly op: 'setVertexBuffer'; readonly slot: number; readonly buffer: GpuBufferHandle; readonly offset: number }
  | {
      readonly op: 'setIndexBuffer';
      readonly buffer: GpuBufferHandle;
      readonly format: GpuIndexFormat;
      readonly offset: number;
    }
  | {
      readonly op: 'setViewport';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly minDepth: number;
      readonly maxDepth: number;
    }
  | { readonly op: 'setScissorRect'; readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  | {
      readonly op: 'draw';
      readonly vertexCount: number;
      readonly instanceCount: number;
      readonly firstVertex: number;
      readonly firstInstance: number;
    }
  | {
      readonly op: 'drawIndexed';
      readonly indexCount: number;
      readonly instanceCount: number;
      readonly firstIndex: number;
      readonly baseVertex: number;
      readonly firstInstance: number;
    }
  | { readonly op: 'endRenderPass' }
  | {
      readonly op: 'copyBufferToBuffer';
      readonly src: GpuBufferHandle;
      readonly srcOffset: number;
      readonly dst: GpuBufferHandle;
      readonly dstOffset: number;
      readonly size: number;
    };

export interface HeadlessBufferRecord {
  readonly desc: GpuBufferDesc;
  readonly data: Uint8Array;
  destroyed: boolean;
}

export interface HeadlessTextureRecord {
  readonly desc: GpuTextureDesc;
  data: Uint8Array;
  destroyed: boolean;
}

function toUint8View(data: ArrayBufferView | ArrayBuffer): Uint8Array {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
}

/** Bytes of one texel of a color format. */
export function bytesPerPixel(format: GpuTextureFormat): number {
  switch (format) {
    case 'r8unorm':
      return 1;
    case 'rg8unorm':
      return 2;
    case 'rgba16float':
      return 8;
    default:
      return 4;
  }
}

export class HeadlessGpuDevice implements GpuDevice {
  readonly backend = 'headless' as const;
  readonly preferredFormat: GpuTextureFormat;
  width: number;
  height: number;

  private nextId = 1;
  readonly buffers = new Map<GpuBufferHandle, HeadlessBufferRecord>();
  readonly textures = new Map<GpuTextureHandle, HeadlessTextureRecord>();
  readonly samplers = new Map<GpuSamplerHandle, GpuSamplerDesc>();
  readonly shaders = new Map<GpuShaderHandle, GpuShaderDesc>();
  readonly pipelines = new Map<GpuPipelineHandle, GpuPipelineDesc>();
  readonly bindGroupLayouts = new Map<GpuBindGroupLayoutHandle, GpuBindGroupLayoutDesc>();
  readonly bindGroups = new Map<GpuBindGroupHandle, GpuBindGroupDesc>();
  private readonly pendingCommandBuffers = new Map<GpuCommandBufferHandle, RecordedGpuCommand[]>();

  readonly submittedCommands: RecordedGpuCommand[] = [];
  presentCount = 0;
  private swapchainTexture: GpuTextureHandle;

  constructor(width = 1280, height = 720, preferredFormat: GpuTextureFormat = 'bgra8unorm') {
    this.width = width;
    this.height = height;
    this.preferredFormat = preferredFormat;
    this.swapchainTexture = this.createTexture({
      label: 'headless-swapchain',
      width,
      height,
      format: preferredFormat,
      usage: GpuTextureUsage.RENDER_ATTACHMENT | GpuTextureUsage.COPY_SRC,
    });
  }

  private allocHandle<T extends number>(): T {
    return this.nextId++ as T;
  }

  createBuffer(desc: GpuBufferDesc): GpuBufferHandle {
    const handle = this.allocHandle<GpuBufferHandle>();
    this.buffers.set(handle, {
      desc,
      data: new Uint8Array(desc.size),
      destroyed: false,
    });
    return handle;
  }

  writeBuffer(handle: GpuBufferHandle, data: ArrayBufferView | ArrayBuffer, offset = 0): void {
    const rec = this.buffers.get(handle);
    if (!rec || rec.destroyed) throw new Error(`Invalid or destroyed GPU buffer handle ${handle}`);
    const src = toUint8View(data);
    if (offset + src.byteLength > rec.data.byteLength) {
      throw new RangeError(
        `writeBuffer overflow: offset ${offset} + ${src.byteLength} > buffer size ${rec.data.byteLength}`,
      );
    }
    rec.data.set(src, offset);
  }

  readBuffer(handle: GpuBufferHandle): Uint8Array {
    const rec = this.buffers.get(handle);
    if (!rec) throw new Error(`Unknown GPU buffer handle ${handle}`);
    return rec.data.slice();
  }

  destroyBuffer(handle: GpuBufferHandle): void {
    const rec = this.buffers.get(handle);
    if (rec) rec.destroyed = true;
  }

  createTexture(desc: GpuTextureDesc): GpuTextureHandle {
    const handle = this.allocHandle<GpuTextureHandle>();
    const layers = desc.depthOrArrayLayers ?? 1;
    const size = desc.width * desc.height * layers * bytesPerPixel(desc.format);
    this.textures.set(handle, {
      desc,
      data: new Uint8Array(size),
      destroyed: false,
    });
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
    const rec = this.textures.get(handle);
    if (!rec || rec.destroyed) throw new Error(`Invalid or destroyed GPU texture handle ${handle}`);
    if (mipLevel >= (rec.desc.mipLevelCount ?? 1)) {
      throw new RangeError(`writeTexture: mip level ${mipLevel} does not exist on texture ${handle}`);
    }
    // Only the base level is kept in memory.
    if (mipLevel > 0) return;
    const src = toUint8View(data);
    const bpp = bytesPerPixel(rec.desc.format);
    const tightRow = width * bpp;
    const stride = bytesPerRow ?? tightRow;
    for (let y = 0; y < height; y++) {
      const srcStart = y * stride;
      const dstStart = y * rec.desc.width * bpp;
      rec.data.set(src.subarray(srcStart, srcStart + tightRow), dstStart);
    }
  }

  readTexture(handle: GpuTextureHandle): Uint8Array {
    const rec = this.textures.get(handle);
    if (!rec) throw new Error(`Unknown GPU texture handle ${handle}`);
    return rec.data.slice();
  }

  destroyTexture(handle: GpuTextureHandle): void {
    const rec = this.textures.get(handle);
    if (rec) rec.destroyed = true;
  }

  createSampler(desc: GpuSamplerDesc = {}): GpuSamplerHandle {
    const handle = this.allocHandle<GpuSamplerHandle>();
    this.samplers.set(handle, desc);
    return handle;
  }

  destroySampler(handle: GpuSamplerHandle): void {
    this.samplers.delete(handle);
  }

  createShaderModule(desc: GpuShaderDesc): GpuShaderHandle {
    const handle = this.allocHandle<GpuShaderHandle>();
    this.shaders.set(handle, desc);
    return handle;
  }

  createRenderPipeline(desc: GpuPipelineDesc): GpuPipelineHandle {
    if (!this.shaders.has(desc.shader)) {
      throw new Error(`Unknown shader handle ${desc.shader}`);
    }
    const handle = this.allocHandle<GpuPipelineHandle>();
    this.pipelines.set(handle, desc);
    return handle;
  }

  createBindGroupLayout(desc: GpuBindGroupLayoutDesc): GpuBindGroupLayoutHandle {
    const handle = this.allocHandle<GpuBindGroupLayoutHandle>();
    this.bindGroupLayouts.set(handle, desc);
    return handle;
  }

  createBindGroup(desc: GpuBindGroupDesc): GpuBindGroupHandle {
    const handle = this.allocHandle<GpuBindGroupHandle>();
    this.bindGroups.set(handle, desc);
    return handle;
  }

  destroyBindGroup(handle: GpuBindGroupHandle): void {
    this.bindGroups.delete(handle);
  }

  getCurrentTexture(): GpuTextureHandle {
    return this.swapchainTexture;
  }

  createCommandEncoder(): GpuCommandEncoder {
    const commands: RecordedGpuCommand[] = [];
    const device = this;
    return {
      beginRenderPass(desc: RenderPassDesc): GpuRenderPassEncoder {
        commands.push({ op: 'beginRenderPass', desc });
        return {
          setPipeline(pipeline) {
            commands.push({ op: 'setPipeline', pipeline });
          },
          setBindGroup(index, bindGroup, dynamicOffsets = []) {
            commands.push({ op: 'setBindGroup', index, bindGroup, dynamicOffsets });
          },
          setVertexBuffer(slot, buffer, offset = 0) {
            commands.push({ op: 'setVertexBuffer', slot, buffer, offset });
          },
          setIndexBuffer(buffer, format, offset = 0) {
            commands.push({ op: 'setIndexBuffer', buffer, format, offset });
          },
          setViewport(x, y, width, height, minDepth = 0, maxDepth = 1) {
            commands.push({ op: 'setViewport', x, y, width, height, minDepth, maxDepth });
          },
          setScissorRect(x, y, width, height) {
            commands.push({ op: 'setScissorRect', x, y, width, height });
          },
          draw(vertexCount, instanceCount = 1, firstVertex = 0, firstInstance = 0) {
            commands.push({ op: 'draw', vertexCount, instanceCount, firstVertex, firstInstance });
          },
          drawIndexed(indexCount, instanceCount = 1, firstIndex = 0, baseVertex = 0, firstInstance = 0) {
            commands.push({ op: 'drawIndexed', indexCount, instanceCount, firstIndex, baseVertex, firstInstance });
          },
          end() {
            commands.push({ op: 'endRenderPass' });
          },
        };
      },
      copyBufferToBuffer(src, srcOffset, dst, dstOffset, size) {
        commands.push({ op: 'copyBufferToBuffer', src, srcOffset, dst, dstOffset, size });
      },
      finish(): GpuCommandBufferHandle {
        const handle = device.allocHandle<GpuCommandBufferHandle>();
        device.pendingCommandBuffers.set(handle, commands);
        return handle;
      },
    };
  }

  submit(commandBuffers: readonly GpuCommandBufferHandle[]): void {
    for (let i = 0; i < commandBuffers.length; i++) {
      const handle = commandBuffers[i]!;
      const cmds = this.pendingCommandBuffers.get(handle);
      if (!cmds) throw new Error(`Unknown command buffer handle ${handle}`);
      this.pendingCommandBuffers.delete(handle);
      this.checkResources(cmds);
      for (let j = 0; j < cmds.length; j++) {
        const cmd = cmds[j]!;
        if (cmd.op === 'copyBufferToBuffer') {
          const srcRec = this.buffers.get(cmd.src);
          const dstRec = this.buffers.get(cmd.dst);
          if (!srcRec || !dstRec) throw new Error('Invalid buffer in copyBufferToBuffer');
          dstRec.data.set(srcRec.data.subarray(cmd.srcOffset, cmd.srcOffset + cmd.size), cmd.dstOffset);
        }
        this.submittedCommands.push(cmd);
      }
    }
  }

  /** Throws where a real device would refuse the commands because of the bind groups or buffers they name. */
  private checkResources(commands: readonly RecordedGpuCommand[]): void {
    let pipeline: GpuPipelineHandle | null = null;
    let bound = new Map<number, GpuBindGroupHandle>();
    for (const cmd of commands) {
      if (cmd.op === 'beginRenderPass') {
        pipeline = null;
        bound = new Map();
      } else if (cmd.op === 'setPipeline') {
        pipeline = cmd.pipeline;
      } else if (cmd.op === 'setBindGroup') {
        if (!this.bindGroups.has(cmd.bindGroup)) {
          throw new Error(`Bind group ${cmd.bindGroup} was destroyed before its commands were submitted`);
        }
        bound.set(cmd.index, cmd.bindGroup);
      } else if (cmd.op === 'setVertexBuffer' || cmd.op === 'setIndexBuffer') {
        if (this.buffers.get(cmd.buffer)?.destroyed) {
          throw new Error(`Buffer ${cmd.buffer} was destroyed before its commands were submitted`);
        }
      } else if ((cmd.op === 'draw' || cmd.op === 'drawIndexed') && pipeline !== null) {
        for (const [index, bindGroup] of bound) this.checkCompatible(pipeline, index, bindGroup);
      }
    }
  }

  private checkCompatible(pipeline: GpuPipelineHandle, index: number, bindGroup: GpuBindGroupHandle): void {
    const { label, bindGroupLayouts } = this.pipelines.get(pipeline)!;
    const group = this.bindGroups.get(bindGroup)!;
    // A pipeline ignores the groups past the ones it declares.
    if (bindGroupLayouts && index >= bindGroupLayouts.length) return;
    const compatible = bindGroupLayouts ? group.layout === bindGroupLayouts[index] : group.pipeline === pipeline;
    if (!compatible) {
      throw new Error(`Bind group "${group.label ?? bindGroup}" does not have the layout of pipeline "${label ?? pipeline}"`);
    }
  }

  present(): void {
    this.presentCount += 1;
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
    const old = this.textures.get(this.swapchainTexture);
    if (old) {
      old.destroyed = true;
    }
    this.swapchainTexture = this.createTexture({
      label: 'headless-swapchain',
      width,
      height,
      format: this.preferredFormat,
      usage: GpuTextureUsage.RENDER_ATTACHMENT | GpuTextureUsage.COPY_SRC,
    });
  }

  clearRecordedCommands(): void {
    this.submittedCommands.length = 0;
  }

  destroy(): void {
    this.pendingCommandBuffers.clear();
  }
}

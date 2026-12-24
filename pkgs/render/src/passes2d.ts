/**
 * 2D RenderPasses:
 * - `SpriteBatchPass` (instanced `Float32Array` quad batching sorted by z-order / texture / blend)
 * - `TilemapPass` (chunked instanced tilemap renderer)
 * - `NineSlicePass` (UI 9-slice quad expander & batched pass)
 * - `TransitionPostPass` (KAG-style offscreen staging back-buffer + rule-image wipe, crossfade,
 *   screen shake, sepia, monochrome, tint, and blur WGSL pass)
 */

import { clamp, isInspectionOn, mat4, mat4Ortho, type EntityId } from '@periberri/core';
import {
  GpuBufferUsage,
  GpuShaderStage,
  GpuTextureUsage,
  type GpuBindGroupHandle,
  type GpuBindGroupLayoutHandle,
  type GpuBlendState,
  type GpuBufferHandle,
  type GpuDevice,
  type GpuPipelineHandle,
  type GpuSamplerHandle,
  type GpuShaderHandle,
  type GpuTextureHandle,
} from '@periberri/hal';
import type { RenderGraphResources, RenderPass, RenderPassContext } from './graph.ts';
import { GrowingBuffer } from './growingBuffer.ts';
import { InstanceScratch } from './instanceScratch.ts';
import { recordSpriteRects, type ViewRect } from './entityPlaces.ts';
import { NINE_SLICE_WGSL, SPRITE_BATCH_WGSL, TILEMAP_WGSL, TRANSITION_POST_WGSL } from './shaders.ts';

export type SpriteBlendMode = 'normal' | 'additive' | 'multiply';

export interface SpriteQuad {
  readonly texture: GpuTextureHandle;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly z?: number;
  readonly rotation?: number;
  readonly anchorX?: number;
  readonly anchorY?: number;
  readonly shearX?: number;
  readonly u0?: number;
  readonly v0?: number;
  readonly u1?: number;
  readonly v1?: number;
  readonly r?: number;
  readonly g?: number;
  readonly b?: number;
  readonly a?: number;
  readonly blend?: SpriteBlendMode;
  /** The entity it is a picture of. Studio outlines and chooses the entity by it. */
  readonly entity?: EntityId;
}

const SPRITE_INSTANCE_FLOATS = 16;
const SPRITE_INSTANCE_BYTES = SPRITE_INSTANCE_FLOATS * 4;

export function blendStateForMode(mode: SpriteBlendMode): GpuBlendState {
  switch (mode) {
    case 'additive':
      return {
        color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
      };
    case 'multiply':
      return {
        color: { srcFactor: 'dst', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      };
    default:
      return {
        color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      };
  }
}

interface DrawBatchRange {
  readonly texture: GpuTextureHandle;
  readonly blend: SpriteBlendMode;
  readonly firstInstance: number;
  readonly instanceCount: number;
}

/**
 * Instanced 2D sprite batching pass sorting quads by `(z, blend, texture)` and uploading
 * a tightly packed `Float32Array` instance buffer once per frame.
 */
export class SpriteBatchPass implements RenderPass {
  readonly name: string;
  enabled = true;
  order: number;

  private readonly queue: SpriteQuad[] = [];
  private readonly instances = new InstanceScratch(SPRITE_INSTANCE_FLOATS);
  private instanceBuffer: GrowingBuffer | null = null;
  private readonly viewUniformData = new Float32Array(20); // mat4 + vec4 screenSize
  private readonly orthoMat = mat4();

  private shader: GpuShaderHandle | null = null;
  private sampler: GpuSamplerHandle | null = null;
  private uniformBuffer: GpuBufferHandle | null = null;
  private readonly pipelines = new Map<SpriteBlendMode, GpuPipelineHandle>();
  /** The pipelines of all blend modes draw with the same bind groups. */
  private bindGroupLayout: GpuBindGroupLayoutHandle | null = null;
  private readonly bindGroups = new Map<GpuTextureHandle, GpuBindGroupHandle>();

  lastQuadCount = 0;
  lastDrawCalls = 0;
  /** Optional override target texture name in `RenderGraphResources` (e.g. `'back'` during staging). */
  targetName: string | null = null;

  constructor(name = 'sprite-batch', order = 100) {
    this.name = name;
    this.order = order;
  }

  push(quad: SpriteQuad): void {
    this.queue.push(quad);
  }

  pushMany(quads: readonly SpriteQuad[]): void {
    for (let i = 0; i < quads.length; i++) {
      this.queue.push(quads[i]!);
    }
  }

  clear(): void {
    this.queue.length = 0;
  }

  /** Tells Studio where the entities of this frame are. */
  private recordEntities({ width, height }: RenderPassContext): void {
    const rects = new Map<EntityId, ViewRect>();
    for (const quad of this.queue.toSorted((a, b) => (a.z ?? 0) - (b.z ?? 0))) {
      if (quad.entity === undefined) continue;
      const left = (quad.x - (quad.anchorX ?? 0) * quad.width) / width;
      const top = (quad.y - (quad.anchorY ?? 0) * quad.height) / height;
      rects.set(quad.entity, { left, top, right: left + quad.width / width, bottom: top + quad.height / height });
    }
    recordSpriteRects(this, rects);
  }

  setup(gpu: GpuDevice): void {
    this.shader = gpu.createShaderModule({ label: `${this.name}:shader`, code: SPRITE_BATCH_WGSL });
    this.instanceBuffer = new GrowingBuffer(
      gpu,
      `${this.name}:instances`,
      GpuBufferUsage.VERTEX | GpuBufferUsage.COPY_DST,
    );
    this.sampler = gpu.createSampler({
      label: `${this.name}:sampler`,
      magFilter: 'linear',
      minFilter: 'linear',
    });
    this.uniformBuffer = gpu.createBuffer({
      label: `${this.name}:uniforms`,
      size: this.viewUniformData.byteLength,
      usage: GpuBufferUsage.UNIFORM | GpuBufferUsage.COPY_DST,
    });

    this.bindGroupLayout = gpu.createBindGroupLayout({
      label: `${this.name}:layout`,
      entries: [
        { binding: 0, visibility: GpuShaderStage.VERTEX | GpuShaderStage.FRAGMENT, type: 'uniform' },
        { binding: 1, visibility: GpuShaderStage.FRAGMENT, type: 'texture' },
        { binding: 2, visibility: GpuShaderStage.FRAGMENT, type: 'sampler' },
      ],
    });

    const modes: readonly SpriteBlendMode[] = ['normal', 'additive', 'multiply'];
    for (let i = 0; i < modes.length; i++) {
      const mode = modes[i]!;
      this.pipelines.set(
        mode,
        gpu.createRenderPipeline({
          label: `${this.name}:pipeline:${mode}`,
          bindGroupLayouts: [this.bindGroupLayout],
          shader: this.shader,
          vertexEntryPoint: 'vs_main',
          fragmentEntryPoint: 'fs_main',
          colorFormat: gpu.preferredFormat,
          blend: blendStateForMode(mode),
          vertexBuffers: [
            {
              arrayStride: SPRITE_INSTANCE_BYTES,
              stepMode: 'instance',
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x4' },
                { shaderLocation: 1, offset: 16, format: 'float32x4' },
                { shaderLocation: 2, offset: 32, format: 'float32x4' },
                { shaderLocation: 3, offset: 48, format: 'float32x4' },
              ],
            },
          ],
        }),
      );
    }
  }

  private getBindGroup(gpu: GpuDevice, texture: GpuTextureHandle): GpuBindGroupHandle {
    let bg = this.bindGroups.get(texture);
    if (bg !== undefined) return bg;
    bg = gpu.createBindGroup({
      label: `${this.name}:bg:${texture}`,
      layout: this.bindGroupLayout!,
      entries: [
        { binding: 0, resource: { type: 'buffer', buffer: this.uniformBuffer! } },
        { binding: 1, resource: { type: 'texture', texture } },
        { binding: 2, resource: { type: 'sampler', sampler: this.sampler! } },
      ],
    });
    this.bindGroups.set(texture, bg);
    return bg;
  }

  execute(ctx: RenderPassContext): void {
    const count = this.queue.length;
    this.lastQuadCount = count;
    this.lastDrawCalls = 0;
    if (isInspectionOn()) this.recordEntities(ctx);
    if (count === 0) return;

    const { gpu, encoder, width, height } = ctx;
    this.instances.reset();

    // Sort by z-order, then blend mode, then texture handle for minimal draw calls
    const sorted = this.queue.slice().sort((a, b) => {
      const dz = (a.z ?? 0) - (b.z ?? 0);
      if (dz !== 0) return dz;
      const ba = a.blend ?? 'normal';
      const bb = b.blend ?? 'normal';
      if (ba !== bb) return ba < bb ? -1 : 1;
      return a.texture - b.texture;
    });

    const batches: DrawBatchRange[] = [];
    let batchTex = sorted[0]!.texture;
    let batchBlend: SpriteBlendMode = sorted[0]!.blend ?? 'normal';
    let batchStart = 0;

    for (let i = 0; i < sorted.length; i++) {
      const q = sorted[i]!;
      const qBlend: SpriteBlendMode = q.blend ?? 'normal';
      if (q.texture !== batchTex || qBlend !== batchBlend) {
        batches.push({
          texture: batchTex,
          blend: batchBlend,
          firstInstance: batchStart,
          instanceCount: i - batchStart,
        });
        batchTex = q.texture;
        batchBlend = qBlend;
        batchStart = i;
      }

      const o = this.instances.alloc();
      this.instances.data[o + 0] = q.x;
      this.instances.data[o + 1] = q.y;
      this.instances.data[o + 2] = q.width;
      this.instances.data[o + 3] = q.height;
      this.instances.data[o + 4] = q.rotation ?? 0;
      this.instances.data[o + 5] = q.anchorX ?? 0;
      this.instances.data[o + 6] = q.anchorY ?? 0;
      this.instances.data[o + 7] = q.shearX ?? 0;
      this.instances.data[o + 8] = q.u0 ?? 0;
      this.instances.data[o + 9] = q.v0 ?? 0;
      this.instances.data[o + 10] = q.u1 ?? 1;
      this.instances.data[o + 11] = q.v1 ?? 1;
      this.instances.data[o + 12] = q.r ?? 1;
      this.instances.data[o + 13] = q.g ?? 1;
      this.instances.data[o + 14] = q.b ?? 1;
      this.instances.data[o + 15] = q.a ?? 1;
    }
    batches.push({
      texture: batchTex,
      blend: batchBlend,
      firstInstance: batchStart,
      instanceCount: sorted.length - batchStart,
    });

    mat4Ortho(this.orthoMat, 0, width, height, 0, -1, 1);
    this.viewUniformData.set(this.orthoMat, 0);
    this.viewUniformData[16] = width;
    this.viewUniformData[17] = height;
    this.viewUniformData[18] = 1 / Math.max(1, width);
    this.viewUniformData[19] = 1 / Math.max(1, height);

    gpu.writeBuffer(this.uniformBuffer!, this.viewUniformData);
    const instanceBuffer = this.instanceBuffer!.upload(this.instances.view);

    const target =
      (this.targetName ? ctx.resources.getTarget(this.targetName) : undefined) ?? ctx.targetTexture;
    const loadOp = ctx.clearedTargets.has(target) ? 'load' : 'clear';
    ctx.clearedTargets.add(target);

    const pass = encoder.beginRenderPass({
      label: this.name,
      colorAttachments: [
        {
          texture: target,
          loadOp,
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
    });
    pass.setVertexBuffer(0, instanceBuffer);

    let activeBlend: SpriteBlendMode | null = null;
    for (let i = 0; i < batches.length; i++) {
      const b = batches[i]!;
      if (b.blend !== activeBlend) {
        pass.setPipeline(this.pipelines.get(b.blend)!);
        activeBlend = b.blend;
      }
      pass.setBindGroup(0, this.getBindGroup(gpu, b.texture));
      pass.draw(6, b.instanceCount, 0, b.firstInstance);
      this.lastDrawCalls += 1;
    }
    pass.end();
    this.queue.length = 0;
  }

  destroy(gpu: GpuDevice): void {
    if (this.uniformBuffer !== null) gpu.destroyBuffer(this.uniformBuffer);
    this.instanceBuffer?.destroy();
    if (this.sampler !== null) gpu.destroySampler(this.sampler);
    for (const bg of this.bindGroups.values()) gpu.destroyBindGroup(bg);
    this.bindGroups.clear();
    this.pipelines.clear();
  }
}

// ---------------------------------------------------------------------------
// TilemapPass (chunked instanced tilemap renderer)
// ---------------------------------------------------------------------------

export interface TilemapChunk {
  readonly id: string;
  readonly texture: GpuTextureHandle;
  readonly originX: number;
  readonly originY: number;
  readonly columns: number;
  readonly rows: number;
  readonly tileWidth: number;
  readonly tileHeight: number;
  readonly atlasColumns: number;
  readonly atlasRows: number;
  /** Row-major tile indices (`-1` or `0` when `emptyTileId` matches means empty). */
  readonly tiles: Uint16Array | Int32Array;
  readonly emptyTileId?: number;
  readonly tint?: readonly [number, number, number, number];
}

const TILE_INSTANCE_FLOATS = 10;
const TILE_INSTANCE_BYTES = TILE_INSTANCE_FLOATS * 4;

export class TilemapPass implements RenderPass {
  readonly name: string;
  enabled = true;
  order: number;

  private readonly chunks: TilemapChunk[] = [];
  private cameraX = 0;
  private cameraY = 0;
  private readonly orthoMat = mat4();
  private readonly uniformData = new Float32Array(20);
  private readonly instances = new InstanceScratch(TILE_INSTANCE_FLOATS);
  private instanceBuffer: GrowingBuffer | null = null;

  private shader: GpuShaderHandle | null = null;
  private pipeline: GpuPipelineHandle | null = null;
  private sampler: GpuSamplerHandle | null = null;
  private uniformBuffer: GpuBufferHandle | null = null;
  private readonly bindGroups = new Map<GpuTextureHandle, GpuBindGroupHandle>();

  lastVisibleTiles = 0;
  lastDrawCalls = 0;

  constructor(name = 'tilemap', order = 50) {
    this.name = name;
    this.order = order;
  }

  setCamera(x: number, y: number): void {
    this.cameraX = x;
    this.cameraY = y;
  }

  setChunks(chunks: readonly TilemapChunk[]): void {
    this.chunks.length = 0;
    for (let i = 0; i < chunks.length; i++) {
      this.chunks.push(chunks[i]!);
    }
  }

  addChunk(chunk: TilemapChunk): void {
    this.chunks.push(chunk);
  }

  setup(gpu: GpuDevice): void {
    this.shader = gpu.createShaderModule({ label: `${this.name}:shader`, code: TILEMAP_WGSL });
    this.instanceBuffer = new GrowingBuffer(
      gpu,
      `${this.name}:instances`,
      GpuBufferUsage.VERTEX | GpuBufferUsage.COPY_DST,
    );
    this.sampler = gpu.createSampler({
      label: `${this.name}:sampler`,
      magFilter: 'nearest',
      minFilter: 'nearest',
    });
    this.uniformBuffer = gpu.createBuffer({
      label: `${this.name}:uniforms`,
      size: this.uniformData.byteLength,
      usage: GpuBufferUsage.UNIFORM | GpuBufferUsage.COPY_DST,
    });
    this.pipeline = gpu.createRenderPipeline({
      label: `${this.name}:pipeline`,
      shader: this.shader,
      vertexEntryPoint: 'vs_main',
      fragmentEntryPoint: 'fs_main',
      colorFormat: gpu.preferredFormat,
      blend: blendStateForMode('normal'),
      vertexBuffers: [
        {
          arrayStride: TILE_INSTANCE_BYTES,
          stepMode: 'instance',
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x2' },
            { shaderLocation: 1, offset: 8, format: 'float32x2' },
            { shaderLocation: 2, offset: 16, format: 'float32x2' },
            { shaderLocation: 3, offset: 24, format: 'float32x4' },
          ],
        },
      ],
    });
  }

  private getBindGroup(gpu: GpuDevice, texture: GpuTextureHandle): GpuBindGroupHandle {
    let bg = this.bindGroups.get(texture);
    if (bg !== undefined) return bg;
    bg = gpu.createBindGroup({
      label: `${this.name}:bg:${texture}`,
      pipeline: this.pipeline!,
      groupIndex: 0,
      entries: [
        { binding: 0, resource: { type: 'buffer', buffer: this.uniformBuffer! } },
        { binding: 1, resource: { type: 'texture', texture } },
        { binding: 2, resource: { type: 'sampler', sampler: this.sampler! } },
      ],
    });
    this.bindGroups.set(texture, bg);
    return bg;
  }

  execute(ctx: RenderPassContext): void {
    this.lastVisibleTiles = 0;
    this.lastDrawCalls = 0;
    if (this.chunks.length === 0) return;

    const { gpu, encoder, width, height } = ctx;
    mat4Ortho(
      this.orthoMat,
      this.cameraX,
      this.cameraX + width,
      this.cameraY + height,
      this.cameraY,
      -1,
      1,
    );

    // Count & pack visible tiles per chunk
    const drawRanges: {
      chunk: TilemapChunk;
      firstInstance: number;
      instanceCount: number;
    }[] = [];

    this.instances.reset();
    for (let c = 0; c < this.chunks.length; c++) {
      const ch = this.chunks[c]!;
      const chunkW = ch.columns * ch.tileWidth;
      const chunkH = ch.rows * ch.tileHeight;
      if (
        ch.originX + chunkW < this.cameraX ||
        ch.originX > this.cameraX + width ||
        ch.originY + chunkH < this.cameraY ||
        ch.originY > this.cameraY + height
      ) {
        continue;
      }

      const emptyId = ch.emptyTileId ?? -1;
      const firstInstance = this.instances.instanceCount;
      const invCols = 1 / Math.max(1, ch.atlasColumns);
      const invRows = 1 / Math.max(1, ch.atlasRows);
      const tint = ch.tint ?? [1, 1, 1, 1];

      for (let row = 0; row < ch.rows; row++) {
        for (let col = 0; col < ch.columns; col++) {
          const tileId = ch.tiles[row * ch.columns + col]!;
          if (tileId === emptyId || tileId < 0) continue;
          const tileIndex = emptyId === 0 ? tileId - 1 : tileId;
          const ax = tileIndex % ch.atlasColumns;
          const ay = Math.floor(tileIndex / ch.atlasColumns);
          const o = this.instances.alloc();
          this.instances.data[o + 0] = ch.originX + col * ch.tileWidth;
          this.instances.data[o + 1] = ch.originY + row * ch.tileHeight;
          this.instances.data[o + 2] = ax * invCols;
          this.instances.data[o + 3] = ay * invRows;
          this.instances.data[o + 4] = invCols;
          this.instances.data[o + 5] = invRows;
          this.instances.data[o + 6] = tint[0];
          this.instances.data[o + 7] = tint[1];
          this.instances.data[o + 8] = tint[2];
          this.instances.data[o + 9] = tint[3];
        }
      }

      const count = this.instances.instanceCount - firstInstance;
      if (count > 0) {
        drawRanges.push({ chunk: ch, firstInstance, instanceCount: count });
      }
    }

    this.lastVisibleTiles = this.instances.instanceCount;
    if (this.lastVisibleTiles === 0) return;
    const instanceBuffer = this.instanceBuffer!.upload(this.instances.view);

    const loadOp = ctx.clearedTargets.has(ctx.targetTexture) ? 'load' : 'clear';
    ctx.clearedTargets.add(ctx.targetTexture);

    const pass = encoder.beginRenderPass({
      label: this.name,
      colorAttachments: [
        {
          texture: ctx.targetTexture,
          loadOp,
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
    });
    pass.setPipeline(this.pipeline!);
    pass.setVertexBuffer(0, instanceBuffer);

    for (let i = 0; i < drawRanges.length; i++) {
      const range = drawRanges[i]!;
      this.uniformData.set(this.orthoMat, 0);
      this.uniformData[16] = range.chunk.tileWidth;
      this.uniformData[17] = range.chunk.tileHeight;
      this.uniformData[18] = 1 / Math.max(1, range.chunk.atlasColumns);
      this.uniformData[19] = 1 / Math.max(1, range.chunk.atlasRows);
      gpu.writeBuffer(this.uniformBuffer!, this.uniformData);
      pass.setBindGroup(0, this.getBindGroup(gpu, range.chunk.texture));
      pass.draw(6, range.instanceCount, 0, range.firstInstance);
      this.lastDrawCalls += 1;
    }
    pass.end();
  }

  destroy(gpu: GpuDevice): void {
    if (this.uniformBuffer !== null) gpu.destroyBuffer(this.uniformBuffer);
    this.instanceBuffer?.destroy();
    if (this.sampler !== null) gpu.destroySampler(this.sampler);
    for (const bg of this.bindGroups.values()) gpu.destroyBindGroup(bg);
    this.bindGroups.clear();
  }
}

// ---------------------------------------------------------------------------
// NineSlicePass (9-Slice UI Panel Renderer)
// ---------------------------------------------------------------------------

export interface NineSliceRect {
  readonly texture: GpuTextureHandle;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Border thickness in destination pixels `[left, top, right, bottom]`. */
  readonly border: readonly [number, number, number, number];
  /** Border inset in normalized UV coordinates `[uLeft, vTop, uRight, vBottom]`. */
  readonly uvBorder: readonly [number, number, number, number];
  readonly uvRect?: readonly [number, number, number, number];
  readonly tint?: readonly [number, number, number, number];
}

export interface ExpandedSliceQuad {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
}

/** Expands one `NineSliceRect` into up to 9 unstretched-corner quads. */
export function expandNineSlice(rect: NineSliceRect): ExpandedSliceQuad[] {
  const [blRaw, btRaw, brRaw, bbRaw] = rect.border;
  const [ul, vt, ur, vb] = rect.uvBorder;
  const uv = rect.uvRect ?? [0, 0, 1, 1];
  const bl = Math.min(blRaw, rect.width * 0.5);
  const br = Math.min(brRaw, rect.width * 0.5);
  const bt = Math.min(btRaw, rect.height * 0.5);
  const bb = Math.min(bbRaw, rect.height * 0.5);

  const xs = [rect.x, rect.x + bl, rect.x + rect.width - br, rect.x + rect.width];
  const ys = [rect.y, rect.y + bt, rect.y + rect.height - bb, rect.y + rect.height];
  const us = [uv[0], uv[0] + ul, uv[2] - ur, uv[2]];
  const vs = [uv[1], uv[1] + vt, uv[3] - vb, uv[3]];

  const out: ExpandedSliceQuad[] = [];
  for (let row = 0; row < 3; row++) {
    const h = ys[row + 1]! - ys[row]!;
    if (h <= 0) continue;
    for (let col = 0; col < 3; col++) {
      const w = xs[col + 1]! - xs[col]!;
      if (w <= 0) continue;
      out.push({
        x: xs[col]!,
        y: ys[row]!,
        width: w,
        height: h,
        u0: us[col]!,
        v0: vs[row]!,
        u1: us[col + 1]!,
        v1: vs[row + 1]!,
      });
    }
  }
  return out;
}

const SLICE_INSTANCE_FLOATS = 12;
const SLICE_INSTANCE_BYTES = SLICE_INSTANCE_FLOATS * 4;

export class NineSlicePass implements RenderPass {
  readonly name: string;
  enabled = true;
  order: number;

  private readonly rects: NineSliceRect[] = [];
  private readonly orthoMat = mat4();
  private readonly viewUniformData = new Float32Array(20);
  private readonly instances = new InstanceScratch(SLICE_INSTANCE_FLOATS, 128);
  private instanceBuffer: GrowingBuffer | null = null;

  private shader: GpuShaderHandle | null = null;
  private pipeline: GpuPipelineHandle | null = null;
  private sampler: GpuSamplerHandle | null = null;
  private uniformBuffer: GpuBufferHandle | null = null;
  private readonly bindGroups = new Map<GpuTextureHandle, GpuBindGroupHandle>();

  lastSliceQuads = 0;

  constructor(name = 'nine-slice', order = 200) {
    this.name = name;
    this.order = order;
  }

  push(rect: NineSliceRect): void {
    this.rects.push(rect);
  }

  clear(): void {
    this.rects.length = 0;
  }

  setup(gpu: GpuDevice): void {
    this.shader = gpu.createShaderModule({ label: `${this.name}:shader`, code: NINE_SLICE_WGSL });
    this.instanceBuffer = new GrowingBuffer(
      gpu,
      `${this.name}:instances`,
      GpuBufferUsage.VERTEX | GpuBufferUsage.COPY_DST,
    );
    this.sampler = gpu.createSampler({
      label: `${this.name}:sampler`,
      magFilter: 'linear',
      minFilter: 'linear',
    });
    this.uniformBuffer = gpu.createBuffer({
      label: `${this.name}:uniforms`,
      size: this.viewUniformData.byteLength,
      usage: GpuBufferUsage.UNIFORM | GpuBufferUsage.COPY_DST,
    });
    this.pipeline = gpu.createRenderPipeline({
      label: `${this.name}:pipeline`,
      shader: this.shader,
      vertexEntryPoint: 'vs_main',
      fragmentEntryPoint: 'fs_main',
      colorFormat: gpu.preferredFormat,
      blend: blendStateForMode('normal'),
      vertexBuffers: [
        {
          arrayStride: SLICE_INSTANCE_BYTES,
          stepMode: 'instance',
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x4' },
            { shaderLocation: 1, offset: 16, format: 'float32x4' },
            { shaderLocation: 2, offset: 32, format: 'float32x4' },
          ],
        },
      ],
    });
  }

  private getBindGroup(gpu: GpuDevice, texture: GpuTextureHandle): GpuBindGroupHandle {
    let bg = this.bindGroups.get(texture);
    if (bg !== undefined) return bg;
    bg = gpu.createBindGroup({
      label: `${this.name}:bg:${texture}`,
      pipeline: this.pipeline!,
      groupIndex: 0,
      entries: [
        { binding: 0, resource: { type: 'buffer', buffer: this.uniformBuffer! } },
        { binding: 1, resource: { type: 'texture', texture } },
        { binding: 2, resource: { type: 'sampler', sampler: this.sampler! } },
      ],
    });
    this.bindGroups.set(texture, bg);
    return bg;
  }

  execute(ctx: RenderPassContext): void {
    this.lastSliceQuads = 0;
    if (this.rects.length === 0) return;
    const { gpu, encoder, width, height } = ctx;

    const draws: { texture: GpuTextureHandle; first: number; count: number }[] = [];
    this.instances.reset();
    for (let i = 0; i < this.rects.length; i++) {
      const rect = this.rects[i]!;
      const quads = expandNineSlice(rect);
      const tint = rect.tint ?? [1, 1, 1, 1];
      const first = this.instances.instanceCount;
      for (let qIdx = 0; qIdx < quads.length; qIdx++) {
        const q = quads[qIdx]!;
        const o = this.instances.alloc();
        this.instances.data[o + 0] = q.x;
        this.instances.data[o + 1] = q.y;
        this.instances.data[o + 2] = q.width;
        this.instances.data[o + 3] = q.height;
        this.instances.data[o + 4] = q.u0;
        this.instances.data[o + 5] = q.v0;
        this.instances.data[o + 6] = q.u1;
        this.instances.data[o + 7] = q.v1;
        this.instances.data[o + 8] = tint[0];
        this.instances.data[o + 9] = tint[1];
        this.instances.data[o + 10] = tint[2];
        this.instances.data[o + 11] = tint[3];
      }
      if (quads.length > 0) {
        draws.push({ texture: rect.texture, first, count: quads.length });
      }
    }

    this.lastSliceQuads = this.instances.instanceCount;
    if (this.lastSliceQuads === 0) return;

    mat4Ortho(this.orthoMat, 0, width, height, 0, -1, 1);
    this.viewUniformData.set(this.orthoMat, 0);
    this.viewUniformData[16] = width;
    this.viewUniformData[17] = height;
    gpu.writeBuffer(this.uniformBuffer!, this.viewUniformData);
    const instanceBuffer = this.instanceBuffer!.upload(this.instances.view);

    const loadOp = ctx.clearedTargets.has(ctx.targetTexture) ? 'load' : 'clear';
    ctx.clearedTargets.add(ctx.targetTexture);

    const pass = encoder.beginRenderPass({
      label: this.name,
      colorAttachments: [
        {
          texture: ctx.targetTexture,
          loadOp,
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
    });
    pass.setPipeline(this.pipeline!);
    pass.setVertexBuffer(0, instanceBuffer);
    for (let i = 0; i < draws.length; i++) {
      const d = draws[i]!;
      pass.setBindGroup(0, this.getBindGroup(gpu, d.texture));
      pass.draw(6, d.count, 0, d.first);
    }
    pass.end();
    this.rects.length = 0;
  }

  destroy(gpu: GpuDevice): void {
    if (this.uniformBuffer !== null) gpu.destroyBuffer(this.uniformBuffer);
    this.instanceBuffer?.destroy();
    if (this.sampler !== null) gpu.destroySampler(this.sampler);
    for (const bg of this.bindGroups.values()) gpu.destroyBindGroup(bg);
    this.bindGroups.clear();
  }
}

// ---------------------------------------------------------------------------
// TransitionPostPass (Offscreen KAG back-buffer staging + rule wipe + PostFX)
// ---------------------------------------------------------------------------

export type TransitionType = 'none' | 'crossfade' | 'rule';

export interface PostFxState {
  transitionType: TransitionType;
  progress: number;
  duration: number;
  softness: number;
  ruleTexture: GpuTextureHandle | null;
  shakeX: number;
  shakeY: number;
  sepia: number;
  monochrome: number;
  tint: [number, number, number, number];
  blurRadius: number;
}

export interface TransitionStartOptions {
  readonly type: Exclude<TransitionType, 'none'>;
  readonly duration: number;
  readonly softness?: number;
  readonly ruleTexture?: GpuTextureHandle;
}

/**
 * Offscreen composition & PostFX pass supporting KAG-style `back` buffer staging
 * (`beginStaging()` -> render multiple sprites/bg to offscreen `back` target -> `commitTransition()`)
 * plus universal rule-image wipe, crossfade, screen shake, sepia, monochrome, tint, and blur.
 */
export class TransitionPostPass implements RenderPass {
  readonly name: string;
  enabled = true;
  order: number;

  readonly state: PostFxState = {
    transitionType: 'none',
    progress: 0,
    duration: 0,
    softness: 0.15,
    ruleTexture: null,
    shakeX: 0,
    shakeY: 0,
    sepia: 0,
    monochrome: 0,
    tint: [1, 1, 1, 1],
    blurRadius: 0,
  };

  private stagingActive = false;
  private frontTargetName = 'stage:front';
  private backTargetName = 'stage:back';

  private shader: GpuShaderHandle | null = null;
  private pipeline: GpuPipelineHandle | null = null;
  private sampler: GpuSamplerHandle | null = null;
  private uniformBuffer: GpuBufferHandle | null = null;
  private defaultRuleTexture: GpuTextureHandle | null = null;
  private readonly uniformData = new Float32Array(16);

  constructor(name = 'transition-post', order = 900) {
    this.name = name;
    this.order = order;
  }

  get isStaging(): boolean {
    return this.stagingActive;
  }

  get activeStagingTargetName(): string {
    return this.backTargetName;
  }

  get activeFrontTargetName(): string {
    return this.frontTargetName;
  }

  /** Begins KAG-style offscreen staging onto the `back` buffer before committing a batch transition. */
  beginStaging(): string {
    this.stagingActive = true;
    return this.backTargetName;
  }

  /** Commits staged `back` composition into a rule-image or crossfade transition. */
  commitTransition(options: TransitionStartOptions): void {
    this.stagingActive = false;
    this.state.transitionType = options.type;
    this.state.duration = Math.max(0, options.duration);
    this.state.progress = options.duration <= 0 ? 1 : 0;
    this.state.softness = options.softness ?? 0.15;
    this.state.ruleTexture = options.ruleTexture ?? null;
    if (options.duration <= 0) {
      this.finishTransition();
    }
  }

  /** Advances active transition timer; swaps front/back targets upon completion. */
  advance(dt: number): void {
    if (this.state.transitionType === 'none' || dt <= 0) return;
    if (this.state.duration <= 0) {
      this.finishTransition();
      return;
    }
    this.state.progress = clamp(this.state.progress + dt / this.state.duration, 0, 1);
    if (this.state.progress >= 1) {
      this.finishTransition();
    }
  }

  /** Immediately completes an in-flight transition (used by skip/fast-forward). */
  finishTransition(): void {
    const prevFront = this.frontTargetName;
    this.frontTargetName = this.backTargetName;
    this.backTargetName = prevFront;
    this.state.transitionType = 'none';
    this.state.progress = 0;
    this.state.duration = 0;
  }

  setShake(x: number, y: number): void {
    this.state.shakeX = x;
    this.state.shakeY = y;
  }

  setColorGrade(options: {
    sepia?: number;
    monochrome?: number;
    tint?: [number, number, number, number];
    blurRadius?: number;
  }): void {
    if (options.sepia !== undefined) this.state.sepia = clamp(options.sepia, 0, 1);
    if (options.monochrome !== undefined) this.state.monochrome = clamp(options.monochrome, 0, 1);
    if (options.tint !== undefined) this.state.tint = [...options.tint];
    if (options.blurRadius !== undefined) this.state.blurRadius = Math.max(0, options.blurRadius);
  }

  setup(gpu: GpuDevice, resources: RenderGraphResources): void {
    resources.ensureTarget(this.frontTargetName, { matchViewport: true });
    resources.ensureTarget(this.backTargetName, { matchViewport: true });

    this.shader = gpu.createShaderModule({ label: `${this.name}:shader`, code: TRANSITION_POST_WGSL });
    this.sampler = gpu.createSampler({
      label: `${this.name}:sampler`,
      magFilter: 'linear',
      minFilter: 'linear',
    });
    this.uniformBuffer = gpu.createBuffer({
      label: `${this.name}:uniforms`,
      size: this.uniformData.byteLength,
      usage: GpuBufferUsage.UNIFORM | GpuBufferUsage.COPY_DST,
    });

    // Default 2x1 horizontal linear gradient rule texture (r8unorm)
    this.defaultRuleTexture = gpu.createTexture({
      label: `${this.name}:default-rule`,
      width: 2,
      height: 1,
      format: 'r8unorm',
      usage: GpuTextureUsage.TEXTURE_BINDING | GpuTextureUsage.COPY_DST,
    });
    gpu.writeTexture(this.defaultRuleTexture, new Uint8Array([0, 255]), 2, 1);

    this.pipeline = gpu.createRenderPipeline({
      label: `${this.name}:pipeline`,
      shader: this.shader,
      vertexEntryPoint: 'vs_main',
      fragmentEntryPoint: 'fs_main',
      colorFormat: gpu.preferredFormat,
    });
  }

  execute(ctx: RenderPassContext): void {
    const { gpu, encoder, resources, width, height, dt } = ctx;
    if (this.state.transitionType !== 'none') {
      this.advance(dt);
    }

    const frontTex = resources.ensureTarget(this.frontTargetName, { matchViewport: true });
    const backTex = resources.ensureTarget(this.backTargetName, { matchViewport: true });
    const ruleTex = this.state.ruleTexture ?? this.defaultRuleTexture!;

    const modeVal =
      this.state.transitionType === 'rule' ? 2 : this.state.transitionType === 'crossfade' ? 1 : 0;

    this.uniformData[0] = modeVal;
    this.uniformData[1] = this.state.progress;
    this.uniformData[2] = this.state.softness;
    this.uniformData[3] = this.state.blurRadius;
    this.uniformData[4] = this.state.shakeX;
    this.uniformData[5] = this.state.shakeY;
    this.uniformData[6] = this.state.sepia;
    this.uniformData[7] = this.state.monochrome;
    this.uniformData[8] = this.state.tint[0];
    this.uniformData[9] = this.state.tint[1];
    this.uniformData[10] = this.state.tint[2];
    this.uniformData[11] = this.state.tint[3];
    this.uniformData[12] = 1 / Math.max(1, width);
    this.uniformData[13] = 1 / Math.max(1, height);
    this.uniformData[14] = width;
    this.uniformData[15] = height;
    gpu.writeBuffer(this.uniformBuffer!, this.uniformData);

    const bindGroup = gpu.createBindGroup({
      label: `${this.name}:bg`,
      pipeline: this.pipeline!,
      groupIndex: 0,
      entries: [
        { binding: 0, resource: { type: 'buffer', buffer: this.uniformBuffer! } },
        { binding: 1, resource: { type: 'texture', texture: frontTex } },
        { binding: 2, resource: { type: 'texture', texture: backTex } },
        { binding: 3, resource: { type: 'texture', texture: ruleTex } },
        { binding: 4, resource: { type: 'sampler', sampler: this.sampler! } },
      ],
    });

    const pass = encoder.beginRenderPass({
      label: this.name,
      colorAttachments: [
        {
          texture: ctx.targetTexture,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
    });
    pass.setPipeline(this.pipeline!);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3, 1, 0, 0);
    pass.end();
    ctx.clearedTargets.add(ctx.targetTexture);
    ctx.afterSubmit(() => gpu.destroyBindGroup(bindGroup));
  }

  destroy(gpu: GpuDevice): void {
    if (this.uniformBuffer !== null) gpu.destroyBuffer(this.uniformBuffer);
    if (this.sampler !== null) gpu.destroySampler(this.sampler);
    if (this.defaultRuleTexture !== null) gpu.destroyTexture(this.defaultRuleTexture);
  }
}

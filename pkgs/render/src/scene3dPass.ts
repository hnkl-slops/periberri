/**
 * `RenderPass` that draws a culled and sorted `Scene3D` frame through `GpuDevice`.
 * Owns the GPU copies of geometries, instances, bones, lines and textures.
 */

import {
  GpuBufferUsage,
  GpuColorWrite,
  GpuShaderStage,
  GpuTextureUsage,
  beginSpan,
  endSpan,
  registerSpan,
  type GpuBindGroupHandle,
  type GpuBindGroupLayoutHandle,
  type GpuBlendState,
  type GpuBufferHandle,
  type GpuDevice,
  type GpuPipelineHandle,
  type GpuRenderPassEncoder,
  type GpuSamplerHandle,
  type GpuShaderHandle,
  type GpuTextureHandle,
  type GpuVertexBufferLayout,
  type GpuVertexFormat,
} from '@periberri/hal';
import { planeGeometry3D, type Geometry3D, type Vec3Tuple } from './geometry3d.ts';
import type { RenderPass, RenderPassContext } from './graph.ts';
import { HYBRID_AO_UNIFORM_BYTES, writeHybridAoUniforms } from './hybridAo.ts';
import { blendStateForMode } from './passes2d.ts';
import {
  Texture3D,
  isKind,
  type InstancedMeshNode3D,
  type LineSegmentsNode3D,
  type Material3D,
  type MeshNode3D,
  type PerspectiveCamera3D,
  type PointLightNode3D,
  type Scene3D,
  type SkinnedMeshNode3D,
  type SpriteNode3D,
  type Texture3DSource,
} from './scene3d.ts';
import { SCENE_3D_WGSL } from './shaders.ts';
import { BoneRows, groupBodies } from './skinnedBodies.ts';

export const MAX_POINT_LIGHTS = 8;

export type DrawableNode3D = MeshNode3D | InstancedMeshNode3D | SpriteNode3D;

/** Visible nodes of one frame, already culled and in draw order. */
export interface Scene3DDrawLists {
  readonly sky: readonly MeshNode3D[];
  readonly opaque: readonly DrawableNode3D[];
  readonly lines: readonly LineSegmentsNode3D[];
  readonly translucent: readonly DrawableNode3D[];
  readonly outlined: readonly (MeshNode3D | InstancedMeshNode3D)[];
  readonly xray: readonly DrawableNode3D[];
  readonly xrayLines: readonly LineSegmentsNode3D[];
  /** At most `MAX_POINT_LIGHTS`. */
  readonly pointLights: readonly PointLightNode3D[];
}

export interface Scene3DFrame {
  readonly scene: Scene3D;
  readonly camera: PerspectiveCamera3D;
  readonly cameraPos: Vec3Tuple;
  readonly lists: Scene3DDrawLists;
  /** Textures that belong to the frame's output. Without them the pass uses its own, sized to the surface. */
  readonly attachments?: Scene3DAttachments;
}

/** The depth texture and, when multisampled, the color texture that resolves into the output. */
export interface Scene3DAttachments {
  readonly depth: GpuTextureHandle;
  readonly multisampledColor: GpuTextureHandle | null;
}

const DEPTH_FORMAT = 'depth24plus-stencil8';

const UNIFORMS_SPAN = registerSpan('scene3d uniforms');
const SKY_SPAN = registerSpan('scene3d prepare sky');
const OPAQUE_SPAN = registerSpan('scene3d prepare opaque');
const LINES_SPAN = registerSpan('scene3d prepare lines');
const TRANSLUCENT_SPAN = registerSpan('scene3d prepare translucent');
const OUTLINE_SPAN = registerSpan('scene3d prepare outlines');
const XRAY_SPAN = registerSpan('scene3d prepare xray');
const UPLOAD_SPAN = registerSpan('scene3d upload draws');
const ENCODE_SPAN = registerSpan('scene3d encode');

/** Creates attachments of one size for `Scene3DPass`. The caller destroys them with `destroyScene3DAttachments`. */
export function createScene3DAttachments(
  gpu: GpuDevice,
  width: number,
  height: number,
  sampleCount: number,
): Scene3DAttachments {
  const usage = GpuTextureUsage.RENDER_ATTACHMENT;
  return {
    depth: gpu.createTexture({ label: 'scene-3d:depth', width, height, format: DEPTH_FORMAT, usage, sampleCount }),
    multisampledColor:
      sampleCount > 1
        ? gpu.createTexture({
            label: 'scene-3d:color',
            width,
            height,
            format: gpu.preferredFormat,
            usage,
            sampleCount,
          })
        : null,
  };
}

/** Frees the textures that `createScene3DAttachments` made. */
export function destroyScene3DAttachments(gpu: GpuDevice, attachments: Scene3DAttachments): void {
  gpu.destroyTexture(attachments.depth);
  if (attachments.multisampledColor !== null) gpu.destroyTexture(attachments.multisampledColor);
}

const SCENE_UNIFORM_BYTES = 512;
/** WebGPU's default `minUniformBufferOffsetAlignment`; also large enough for `DrawUniforms` and `SkyUniforms`. */
const DRAW_UNIFORM_STRIDE = 256;
const OUTLINE_WIDTH = 0.005;

/**
 * GPU copies of nodes that no `execute` has drawn for this many calls are released.
 * A frame that draws to the surface and to render targets calls `execute` once for each.
 */
const UNUSED_EXECUTES_BEFORE_RELEASE = 1800;
const RELEASE_CHECK_INTERVAL = 60;

// Mirrors of the constants in SCENE_3D_WGSL
const KIND_LIT = 0;
const KIND_UNLIT = 1;
const KIND_GLASS = 2;
const FLAG_VERTEX_COLORS = 1;
const FLAG_DOUBLE_SIDE = 2;
const FLAG_TOON_STEPS = 4;
const FLAG_USE_AO = 8;
const FLAG_SIZE_ATTENUATION = 16;
const FLAG_BILLBOARD = 32;
const FLAG_FOG = 64;
const FLAG_OVERLAY = 128;

type MeshVariant = 'mesh' | 'instanced' | 'skinned';
type DrawMode = 'normal' | 'xray' | 'outlineMask' | 'outlineRim';

interface GrowableBuffer {
  handle: GpuBufferHandle;
  size: number;
}

interface CachedResource {
  lastUsedExecute: number;
}

interface GeometryGpu extends CachedResource {
  version: number;
  readonly positions: GrowableBuffer;
  /** Null when the geometry has no data for every vertex. */
  readonly normals: GrowableBuffer | null;
  readonly uvs: GrowableBuffer | null;
  readonly aoUvs: GrowableBuffer | null;
  readonly colors: GrowableBuffer | null;
  readonly indices: GrowableBuffer | null;
}

interface InstancesGpu extends CachedResource {
  version: number;
  uploadedCount: number;
  readonly matrices: GrowableBuffer;
  readonly colors: GrowableBuffer;
  readonly uvRects: GrowableBuffer;
}

/** The joints or the weights of the vertices of a skinned mesh. */
interface SkinVerticesGpu extends CachedResource {
  readonly buffer: GrowableBuffer;
}

interface LinesGpu extends CachedResource {
  version: number;
  readonly positions: GrowableBuffer;
}

interface TextureGpu extends CachedResource {
  version: number;
  texture: GpuTextureHandle;
  width: number;
  height: number;
  mipLevelCount: number;
  format: 'rgba8unorm' | 'r8unorm';
}

interface TextureGroupGpu extends CachedResource {
  readonly bindGroup: GpuBindGroupHandle;
}

/** One draw call with every GPU resource resolved. */
interface PreparedDraw {
  readonly pipeline: GpuPipelineHandle;
  readonly uniformOffset: number;
  readonly textures: GpuBindGroupHandle | null;
  readonly isSkinned: boolean;
  readonly vertexBuffers: readonly GpuBufferHandle[];
  readonly indexBuffer: GpuBufferHandle | null;
  readonly first: number;
  readonly count: number;
  readonly instanceCount: number;
}

const BLEND_STATES: Record<PipelineState['blend'], GpuBlendState | undefined> = {
  none: undefined,
  straight: blendStateForMode('normal'),
  premultiplied: {
    color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  },
};

interface PipelineState {
  readonly vertexEntryPoint: string;
  readonly fragmentEntryPoint: string;
  readonly variant: MeshVariant | 'positionOnly';
  readonly lineList: boolean;
  readonly cull: boolean;
  readonly blend: 'none' | 'straight' | 'premultiplied';
  readonly depthTest: boolean;
  readonly depthWrite: boolean;
  readonly depthBias: number;
  readonly stencil: 'ignore' | 'mark' | 'outsideMark';
}

function floatBuffer(stepMode: 'vertex' | 'instance', location: number, format: GpuVertexFormat, stride: number): GpuVertexBufferLayout {
  return { arrayStride: stride, stepMode, attributes: [{ shaderLocation: location, offset: 0, format }] };
}

const MESH_BUFFERS: readonly GpuVertexBufferLayout[] = [
  floatBuffer('vertex', 0, 'float32x3', 12),
  floatBuffer('vertex', 1, 'float32x3', 12),
  floatBuffer('vertex', 2, 'float32x2', 8),
  floatBuffer('vertex', 3, 'float32x2', 8),
  floatBuffer('vertex', 4, 'float32x4', 16),
];

const VERTEX_LAYOUTS: Record<MeshVariant | 'positionOnly', readonly GpuVertexBufferLayout[]> = {
  positionOnly: [floatBuffer('vertex', 0, 'float32x3', 12)],
  mesh: MESH_BUFFERS,
  instanced: [
    ...MESH_BUFFERS,
    {
      arrayStride: 64,
      stepMode: 'instance',
      attributes: [0, 1, 2, 3].map((column) => ({
        shaderLocation: 5 + column,
        offset: column * 16,
        format: 'float32x4',
      })),
    },
    floatBuffer('instance', 9, 'float32x4', 16),
    floatBuffer('instance', 10, 'float32x4', 16),
  ],
  skinned: [
    ...MESH_BUFFERS,
    floatBuffer('vertex', 5, 'float32x4', 16),
    floatBuffer('vertex', 6, 'float32x4', 16),
  ],
};

function drawRange(geometry: Geometry3D): { first: number; count: number } {
  const total = geometry.indices ? geometry.indices.length : geometry.vertexCount;
  const available = Math.max(0, total - geometry.drawStart);
  return { first: geometry.drawStart, count: Math.min(geometry.drawCount ?? available, available) };
}

function flipRows(data: Uint8Array, rowBytes: number): Uint8Array {
  const out = new Uint8Array(data.length);
  const rows = data.length / rowBytes;
  for (let y = 0; y < rows; y++) {
    out.set(data.subarray(y * rowBytes, (y + 1) * rowBytes), (rows - 1 - y) * rowBytes);
  }
  return out;
}

/** Halves an RGBA8 image with a 2x2 box filter. */
function halveRgba(src: Uint8Array, width: number, height: number): Uint8Array {
  const outWidth = Math.max(1, width >> 1);
  const outHeight = Math.max(1, height >> 1);
  const out = new Uint8Array(outWidth * outHeight * 4);
  const right = width > 1 ? 4 : 0;
  const down = height > 1 ? width * 4 : 0;
  for (let y = 0; y < outHeight; y++) {
    for (let x = 0; x < outWidth; x++) {
      const from = (y * 2 * width + x * 2) * 4;
      const to = (y * outWidth + x) * 4;
      for (let c = 0; c < 4; c++) {
        out[to + c] =
          (src[from + c]! + src[from + right + c]! + src[from + down + c]! + src[from + down + right + c]! + 2) >> 2;
      }
    }
  }
  return out;
}

/** Reads a texture source as tightly packed texels with the first row at `v = 0`. */
function readTexels(
  source: Exclude<Texture3DSource, { readonly kind: 'gpu' }>,
  flipY: boolean,
): {
  data: Uint8Array;
  width: number;
  height: number;
  format: 'rgba8unorm' | 'r8unorm';
} {
  if (source.kind === 'canvas') {
    const { width, height } = source.canvas;
    if (width === 0 || height === 0) {
      return { data: new Uint8Array(4), width: 1, height: 1, format: 'rgba8unorm' };
    }
    const ctx = source.canvas.getContext('2d') as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!ctx) throw new Error('Texture3D canvas source must be a 2D canvas');
    const data = new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer);
    return { data: flipY ? flipRows(data, width * 4) : data, width, height, format: 'rgba8unorm' };
  }
  const { width, height, data } = source;
  const format = source.kind === 'r8' ? 'r8unorm' : 'rgba8unorm';
  const rowBytes = source.kind === 'r8' ? width : width * 4;
  return { data: flipY ? flipRows(data, rowBytes) : data, width, height, format };
}

function expandRgbToRgba(rgb: Float32Array): Float32Array {
  const out = new Float32Array((rgb.length / 3) * 4);
  for (let from = 0, to = 0; from < rgb.length; from += 3, to += 4) {
    out[to] = rgb[from]!;
    out[to + 1] = rgb[from + 1]!;
    out[to + 2] = rgb[from + 2]!;
    out[to + 3] = 1;
  }
  return out;
}

/** Everything that exists from `setup` until `destroy`. */
interface PassResources {
  readonly shader: GpuShaderHandle;
  readonly sceneLayout: GpuBindGroupLayoutHandle;
  readonly drawLayout: GpuBindGroupLayoutHandle;
  readonly textureLayout: GpuBindGroupLayoutHandle;
  readonly boneLayout: GpuBindGroupLayoutHandle;
  readonly sceneUniforms: GpuBufferHandle;
  readonly aoUniforms: GpuBufferHandle;
}

export class Scene3DPass implements RenderPass {
  readonly name = 'scene-3d';
  readonly sampleCount: number;

  private frame: Scene3DFrame | null = null;
  private executeCount = 0;
  private resources: PassResources | null = null;

  private readonly pipelines = new Map<string, GpuPipelineHandle>();
  private readonly samplers = new Map<string, GpuSamplerHandle>();
  private readonly geometries = new Map<Geometry3D, GeometryGpu>();
  private readonly instances = new Map<InstancedMeshNode3D, InstancesGpu>();
  /** By the array itself, which every body of a model shares. */
  private readonly skinVertices = new Map<Float32Array, SkinVerticesGpu>();
  private readonly lines = new Map<LineSegmentsNode3D, LinesGpu>();
  private readonly textures = new Map<Texture3D, TextureGpu>();
  private readonly textureGroups = new Map<string, TextureGroupGpu>();

  private readonly white = new Texture3D({
    kind: 'rgba',
    width: 1,
    height: 1,
    data: new Uint8Array([255, 255, 255, 255]),
  });
  private readonly spriteQuad = planeGeometry3D(1, 1);

  private sceneGroup: { key: string; bindGroup: GpuBindGroupHandle } | null = null;
  private drawUniforms: GrowableBuffer | null = null;
  private drawGroup: GpuBindGroupHandle | null = null;
  private readonly boneRows = new BoneRows();
  private bones: GrowableBuffer | null = null;
  private boneGroup: GpuBindGroupHandle | null = null;
  /** Stands in for vertex attributes that a geometry does not have. GPU buffers start zeroed. */
  private zeroVertices: GrowableBuffer | null = null;
  /** Zero buffers that were outgrown while draws of the current frame already used them. */
  private readonly outgrownZeroVertices: GpuBufferHandle[] = [];

  private readonly sceneData = new Float32Array(SCENE_UNIFORM_BYTES / 4);
  private readonly sceneDataU32 = new Uint32Array(this.sceneData.buffer);
  private readonly aoData = new ArrayBuffer(HYBRID_AO_UNIFORM_BYTES);
  private drawData = new Float32Array(0);
  private drawDataU32 = new Uint32Array(0);
  private drawCount = 0;

  constructor(sampleCount: number) {
    this.sampleCount = sampleCount;
  }

  setFrame(frame: Scene3DFrame): void {
    this.frame = frame;
  }

  /** Creates the shader and layouts once. `Scene3DRenderer` calls it before drawing into a render target. */
  setup(gpu: GpuDevice): void {
    if (this.resources) return;
    const { VERTEX, FRAGMENT } = GpuShaderStage;
    const uniformUsage = GpuBufferUsage.UNIFORM | GpuBufferUsage.COPY_DST;
    this.resources = {
      shader: gpu.createShaderModule({ label: 'scene-3d:shader', code: SCENE_3D_WGSL }),
      sceneLayout: gpu.createBindGroupLayout({
        label: 'scene-3d:scene',
        entries: [
          { binding: 0, visibility: VERTEX | FRAGMENT, type: 'uniform' },
          { binding: 1, visibility: FRAGMENT, type: 'uniform' },
          { binding: 2, visibility: FRAGMENT, type: 'texture' },
          { binding: 3, visibility: FRAGMENT, type: 'sampler' },
        ],
      }),
      drawLayout: gpu.createBindGroupLayout({
        label: 'scene-3d:draw',
        entries: [{ binding: 0, visibility: VERTEX | FRAGMENT, type: 'uniform', hasDynamicOffset: true }],
      }),
      textureLayout: gpu.createBindGroupLayout({
        label: 'scene-3d:textures',
        entries: [0, 1, 2].flatMap((slot) => [
          { binding: slot * 2, visibility: FRAGMENT, type: 'texture' as const },
          { binding: slot * 2 + 1, visibility: FRAGMENT, type: 'sampler' as const },
        ]),
      }),
      boneLayout: gpu.createBindGroupLayout({
        label: 'scene-3d:bones',
        entries: [{ binding: 0, visibility: VERTEX, type: 'read-only-storage' }],
      }),
      sceneUniforms: gpu.createBuffer({
        label: 'scene-3d:scene-uniforms',
        size: SCENE_UNIFORM_BYTES,
        usage: uniformUsage,
      }),
      aoUniforms: gpu.createBuffer({
        label: 'scene-3d:ao-uniforms',
        size: HYBRID_AO_UNIFORM_BYTES,
        usage: uniformUsage,
      }),
    };
  }

  execute(ctx: RenderPassContext): void {
    const { gpu, encoder } = ctx;
    const { frame, resources } = this;
    if (!frame || !resources) return;
    this.executeCount++;
    this.drawCount = 0;
    this.boneRows.clear();
    ctx.afterSubmit(() => {
      for (const buffer of this.outgrownZeroVertices.splice(0)) gpu.destroyBuffer(buffer);
    });

    const { scene, lists } = frame;
    // Every buffer write lands before the first draw of the submit, so all data is prepared up front.
    beginSpan(UNIFORMS_SPAN);
    this.writeSceneUniforms(gpu, resources, frame);
    const sceneGroup = this.ensureSceneGroup(gpu, resources, scene);
    endSpan(UNIFORMS_SPAN);
    const draws: PreparedDraw[] = [];
    const add = (draw: PreparedDraw | null): void => {
      if (draw) draws.push(draw);
    };
    const hasFog = scene.fog !== null;
    beginSpan(SKY_SPAN);
    for (const node of lists.sky) add(this.prepareSky(gpu, resources, scene, node));
    endSpan(SKY_SPAN);
    beginSpan(OPAQUE_SPAN);
    for (const { node, bodies } of groupBodies(lists.opaque)) {
      add(this.prepareMesh(gpu, resources, node, 'normal', hasFog, bodies));
    }
    endSpan(OPAQUE_SPAN);
    beginSpan(LINES_SPAN);
    for (const node of lists.lines) add(this.prepareLine(gpu, resources, node, true, hasFog));
    endSpan(LINES_SPAN);
    beginSpan(TRANSLUCENT_SPAN);
    for (const node of lists.translucent) add(this.prepareMesh(gpu, resources, node, 'normal', hasFog));
    endSpan(TRANSLUCENT_SPAN);
    beginSpan(OUTLINE_SPAN);
    // A body is made of many nodes. All are masked before any rim, or the rims of its parts would cross its inside.
    for (const { node, bodies } of groupBodies(lists.outlined)) {
      add(this.prepareMesh(gpu, resources, node, 'outlineMask', false, bodies));
    }
    for (const { node, bodies } of groupBodies(lists.outlined, true)) {
      add(this.prepareMesh(gpu, resources, node, 'outlineRim', false, bodies));
    }
    endSpan(OUTLINE_SPAN);
    beginSpan(XRAY_SPAN);
    // Markers seen through walls skip fog so that they stay vivid at any distance
    for (const node of lists.xray) add(this.prepareMesh(gpu, resources, node, 'xray', false));
    for (const node of lists.xrayLines) add(this.prepareLine(gpu, resources, node, false, false));
    endSpan(XRAY_SPAN);
    beginSpan(UPLOAD_SPAN);
    const drawGroup = this.uploadDrawUniforms(gpu, resources);
    const boneGroup = this.uploadBones(gpu, resources);
    endSpan(UPLOAD_SPAN);

    const { depth, multisampledColor } = frame.attachments ?? this.surfaceAttachments(ctx);
    const multisampled = multisampledColor !== null;
    const color = multisampledColor ?? ctx.targetTexture;
    const [r, g, b] = scene.backgroundColor;
    beginSpan(ENCODE_SPAN);
    const pass = encoder.beginRenderPass({
      label: 'scene-3d',
      colorAttachments: [
        {
          texture: color,
          resolveTarget: multisampled ? ctx.targetTexture : undefined,
          loadOp: 'clear',
          storeOp: multisampled ? 'discard' : 'store',
          // Draws never write alpha, so the canvas stays opaque
          clearValue: { r, g, b, a: 1 },
        },
      ],
      depthStencilAttachment: {
        texture: depth,
        depthLoadOp: 'clear',
        depthStoreOp: 'discard',
        depthClearValue: 1,
        stencilLoadOp: 'clear',
        stencilStoreOp: 'discard',
        // Outlined bodies write 0 and their rims draw where the stencil is not 0
        stencilClearValue: 1,
      },
    });
    ctx.clearedTargets.add(ctx.targetTexture);
    pass.setBindGroup(0, sceneGroup);
    for (const draw of draws) this.encodeDraw(pass, draw, drawGroup, boneGroup);
    pass.end();
    endSpan(ENCODE_SPAN);

    if (this.executeCount % RELEASE_CHECK_INTERVAL === 0) {
      this.releaseUnusedSince(gpu, this.executeCount - UNUSED_EXECUTES_BEFORE_RELEASE);
    }
  }

  private surfaceAttachments(ctx: RenderPassContext): Scene3DAttachments {
    const usage = GpuTextureUsage.RENDER_ATTACHMENT;
    const depth = ctx.resources.ensureTarget('scene-3d:depth', {
      format: DEPTH_FORMAT,
      usage,
      sampleCount: this.sampleCount,
    });
    const multisampledColor =
      this.sampleCount > 1
        ? ctx.resources.ensureTarget('scene-3d:color', { usage, sampleCount: this.sampleCount })
        : null;
    return { depth, multisampledColor };
  }

  /** Frees everything `setup` and `execute` made. Calling it again does nothing. */
  destroy(gpu: GpuDevice): void {
    if (!this.resources) return;
    this.releaseUnusedSince(gpu, this.executeCount + 1);
    for (const sampler of this.samplers.values()) gpu.destroySampler(sampler);
    this.samplers.clear();
    if (this.sceneGroup) gpu.destroyBindGroup(this.sceneGroup.bindGroup);
    if (this.drawGroup !== null) gpu.destroyBindGroup(this.drawGroup);
    if (this.drawUniforms) gpu.destroyBuffer(this.drawUniforms.handle);
    if (this.boneGroup !== null) gpu.destroyBindGroup(this.boneGroup);
    if (this.bones) gpu.destroyBuffer(this.bones.handle);
    if (this.zeroVertices) gpu.destroyBuffer(this.zeroVertices.handle);
    gpu.destroyBuffer(this.resources.sceneUniforms);
    gpu.destroyBuffer(this.resources.aoUniforms);
    this.sceneGroup = null;
    this.drawGroup = null;
    this.drawUniforms = null;
    this.boneGroup = null;
    this.bones = null;
    this.zeroVertices = null;
    this.resources = null;
  }

  private encodeDraw(
    pass: GpuRenderPassEncoder,
    draw: PreparedDraw,
    drawGroup: GpuBindGroupHandle,
    boneGroup: GpuBindGroupHandle | null,
  ): void {
    pass.setPipeline(draw.pipeline);
    pass.setBindGroup(1, drawGroup, [draw.uniformOffset]);
    if (draw.textures !== null) pass.setBindGroup(2, draw.textures);
    if (draw.isSkinned && boneGroup !== null) pass.setBindGroup(3, boneGroup);
    for (let slot = 0; slot < draw.vertexBuffers.length; slot++) {
      pass.setVertexBuffer(slot, draw.vertexBuffers[slot]!);
    }
    if (draw.indexBuffer !== null) {
      pass.setIndexBuffer(draw.indexBuffer, 'uint32');
      pass.drawIndexed(draw.count, draw.instanceCount, draw.first);
    } else {
      pass.draw(draw.count, draw.instanceCount, draw.first);
    }
  }

  // -------------------------------------------------------------------------
  // Uniforms
  // -------------------------------------------------------------------------

  private writeSceneUniforms(gpu: GpuDevice, resources: PassResources, frame: Scene3DFrame): void {
    const { scene, camera, cameraPos, lists } = frame;
    const data = this.sceneData;
    data.set(camera.viewMatrix, 0);
    data.set(camera.projMatrix, 16);
    // The camera's clip z spans -w..w and WebGPU's spans 0..w
    for (let column = 0; column < 4; column++) {
      const z = 16 + column * 4 + 2;
      data[z] = (data[z]! + data[z + 1]!) * 0.5;
    }
    data.set(cameraPos, 32);
    const [sx, sy, sz] = scene.sunDirection;
    const sunLength = Math.hypot(sx, sy, sz);
    data.set(sunLength > 0 ? [sx / sunLength, sy / sunLength, sz / sunLength] : [0, 1, 0], 36);
    data[39] = scene.sunIntensity;
    data.set(scene.sunColor, 40);
    data[43] = scene.ambientIntensity;
    data.set(scene.skyLightColor, 44);
    data.set(scene.groundLightColor, 48);
    if (scene.fog) {
      data.set(scene.fog.color, 52);
      data[56] = scene.fog.near;
      data[57] = scene.fog.far;
    }
    this.sceneDataU32[60] = lists.pointLights.length;
    lists.pointLights.forEach((light, i) => {
      data.set(light.getWorldPosition(), 64 + i * 4);
      data[64 + i * 4 + 3] = light.reach;
      data.set(light.color, 96 + i * 4);
      data[96 + i * 4 + 3] = light.intensity;
    });
    gpu.writeBuffer(resources.sceneUniforms, data);

    writeHybridAoUniforms(this.aoData, scene.contactCapsules, scene.contactBoxes);
    gpu.writeBuffer(resources.aoUniforms, this.aoData);
  }

  private ensureSceneGroup(gpu: GpuDevice, resources: PassResources, scene: Scene3D): GpuBindGroupHandle {
    const atlas = scene.aoAtlasTexture ?? this.white;
    const { texture, sampler } = this.ensureTexture(gpu, atlas);
    const key = `${texture}:${sampler}`;
    if (this.sceneGroup?.key === key) return this.sceneGroup.bindGroup;
    if (this.sceneGroup) gpu.destroyBindGroup(this.sceneGroup.bindGroup);
    const bindGroup = gpu.createBindGroup({
      label: 'scene-3d:scene',
      layout: resources.sceneLayout,
      entries: [
        { binding: 0, resource: { type: 'buffer', buffer: resources.sceneUniforms } },
        { binding: 1, resource: { type: 'buffer', buffer: resources.aoUniforms } },
        { binding: 2, resource: { type: 'texture', texture } },
        { binding: 3, resource: { type: 'sampler', sampler } },
      ],
    });
    this.sceneGroup = { key, bindGroup };
    return bindGroup;
  }

  /** Reserves the next zeroed `DRAW_UNIFORM_STRIDE` slot and returns its index in 32-bit words. */
  private reserveDrawUniforms(): number {
    const words = DRAW_UNIFORM_STRIDE / 4;
    const start = this.drawCount * words;
    if (start + words > this.drawData.length) {
      const grown = new Float32Array(Math.max(this.drawData.length * 2, 256 * words));
      grown.set(this.drawData);
      this.drawData = grown;
      this.drawDataU32 = new Uint32Array(grown.buffer);
    }
    this.drawData.fill(0, start, start + words);
    this.drawCount++;
    return start;
  }

  private uploadDrawUniforms(gpu: GpuDevice, resources: PassResources): GpuBindGroupHandle {
    if (this.drawGroup === null || !this.drawUniforms || this.drawUniforms.size < this.drawData.byteLength) {
      if (this.drawUniforms) gpu.destroyBuffer(this.drawUniforms.handle);
      if (this.drawGroup !== null) gpu.destroyBindGroup(this.drawGroup);
      const size = Math.max(DRAW_UNIFORM_STRIDE, this.drawData.byteLength);
      const handle = gpu.createBuffer({
        label: 'scene-3d:draw-uniforms',
        size,
        usage: GpuBufferUsage.UNIFORM | GpuBufferUsage.COPY_DST,
      });
      this.drawUniforms = { handle, size };
      this.drawGroup = gpu.createBindGroup({
        label: 'scene-3d:draw',
        layout: resources.drawLayout,
        entries: [
          { binding: 0, resource: { type: 'buffer', buffer: handle, offset: 0, size: DRAW_UNIFORM_STRIDE } },
        ],
      });
    }
    if (this.drawCount > 0) {
      const used = this.drawData.subarray(0, (this.drawCount * DRAW_UNIFORM_STRIDE) / 4);
      gpu.writeBuffer(this.drawUniforms.handle, used);
    }
    return this.drawGroup;
  }

  /** Null for a frame without skinned meshes. */
  private uploadBones(gpu: GpuDevice, resources: PassResources): GpuBindGroupHandle | null {
    const { data, count } = this.boneRows;
    if (count === 0) return null;
    if (this.boneGroup === null || !this.bones || this.bones.size < data.byteLength) {
      if (this.boneGroup !== null) gpu.destroyBindGroup(this.boneGroup);
      if (this.bones) gpu.destroyBuffer(this.bones.handle);
      const size = data.byteLength;
      const handle = gpu.createBuffer({
        label: 'scene-3d:bones',
        size,
        usage: GpuBufferUsage.STORAGE | GpuBufferUsage.COPY_DST,
      });
      this.bones = { handle, size };
      this.boneGroup = gpu.createBindGroup({
        label: 'scene-3d:bones',
        layout: resources.boneLayout,
        entries: [{ binding: 0, resource: { type: 'buffer', buffer: handle } }],
      });
    }
    gpu.writeBuffer(this.bones.handle, data.subarray(0, count * 16));
    return this.boneGroup;
  }

  // -------------------------------------------------------------------------
  // Draw preparation
  // -------------------------------------------------------------------------

  private prepareSky(
    gpu: GpuDevice,
    resources: PassResources,
    scene: Scene3D,
    node: MeshNode3D,
  ): PreparedDraw | null {
    const { geometry, material } = node;
    const { first, count } = drawRange(geometry);
    if (count === 0) return null;
    const background = scene.backgroundColor;
    const sky = material.skyUniforms ?? {
      zenith: [0.36, 0.62, 0.92],
      middle: [0.62, 0.8, 0.96],
      middleAt: 0.38,
      horizon: scene.fog?.color ?? [background[0], background[1], background[2]],
      cloud: [1, 1, 1],
      cloudShade: [0.85, 0.9, 0.96],
      cloudCover: 0.34,
      sunDirection: scene.sunDirection,
      time: performance.now() * 0.001,
    };
    const start = this.reserveDrawUniforms();
    const data = this.drawData;
    const put = (slot: number, xyz: readonly number[], w: number): void => {
      data.set(xyz, start + slot * 4);
      data[start + slot * 4 + 3] = w;
    };
    put(0, sky.zenith, sky.middleAt);
    put(1, sky.middle, sky.cloudCover);
    put(2, sky.horizon, sky.time);
    put(3, sky.cloud, material.skyUniforms ? 0 : 1);
    put(4, sky.cloudShade, Math.max(1, ...node.getWorldScale().map(Math.abs)));
    put(5, sky.sunDirection, 0);

    const geo = this.ensureGeometry(gpu, geometry);
    return {
      pipeline: this.ensurePipeline(gpu, resources, {
        vertexEntryPoint: 'vs_sky',
        fragmentEntryPoint: 'fs_sky',
        variant: 'positionOnly',
        lineList: false,
        cull: false,
        blend: 'none',
        depthTest: true,
        depthWrite: false,
        depthBias: 0,
        stencil: 'ignore',
      }),
      uniformOffset: start * 4,
      textures: null,
      isSkinned: false,
      vertexBuffers: [geo.positions.handle],
      indexBuffer: geo.indices?.handle ?? null,
      first,
      count,
      instanceCount: 1,
    };
  }

  private prepareLine(
    gpu: GpuDevice,
    resources: PassResources,
    node: LineSegmentsNode3D,
    depthTest: boolean,
    fog: boolean,
  ): PreparedDraw | null {
    const available = Math.floor(node.positions.length / 3);
    const count = Math.min(node.drawVertexCount ?? available, available) & ~1;
    if (count < 2) return null;
    const { material } = node;
    const start = this.reserveDrawUniforms();
    this.drawData.set(node.worldMatrix, start);
    this.drawData.set(material.color, start + 16);
    this.drawData[start + 19] = material.opacity;
    this.drawDataU32[start + 49] = fog ? FLAG_FOG : 0;
    return {
      pipeline: this.ensurePipeline(gpu, resources, {
        vertexEntryPoint: 'vs_line',
        fragmentEntryPoint: 'fs_line',
        variant: 'positionOnly',
        lineList: true,
        cull: false,
        blend: material.transparent || material.opacity < 1 ? 'straight' : 'none',
        depthTest,
        depthWrite: false,
        depthBias: 0,
        stencil: 'ignore',
      }),
      uniformOffset: start * 4,
      textures: null,
      isSkinned: false,
      vertexBuffers: [this.ensureLines(gpu, node).positions.handle],
      indexBuffer: null,
      first: 0,
      count,
      instanceCount: 1,
    };
  }

  /** `bodies` are the skinned meshes to draw with this one, itself among them, when there are others like it. */
  private prepareMesh(
    gpu: GpuDevice,
    resources: PassResources,
    node: DrawableNode3D,
    mode: DrawMode,
    fog: boolean,
    bodies: readonly SkinnedMeshNode3D[] | null = null,
  ): PreparedDraw | null {
    const { material } = node;
    const isSprite = node.kind === 'sprite';
    const isInstanced = node.kind === 'instancedMesh';
    const geometry = isSprite ? this.spriteQuad : node.geometry;
    const { first, count } = drawRange(geometry);
    const instanceCount = isInstanced ? Math.min(node.count, node.maxCount) : (bodies?.length ?? 1);
    if (count === 0 || instanceCount <= 0) return null;

    const billboard = isSprite || (isInstanced && node.billboard);
    const isOutline = mode === 'outlineMask' || mode === 'outlineRim';
    const geo = this.ensureGeometry(gpu, geometry);
    const start = this.writeMeshUniforms(node, mode, billboard, fog, geo.colors !== null);

    const vertexBuffers = [geo.positions, geo.normals, geo.uvs, geo.aoUvs, geo.colors].map(
      (buffer) => buffer?.handle ?? this.ensureZeroVertices(gpu, geometry.vertexCount),
    );
    let variant: MeshVariant = 'mesh';
    if (isInstanced) {
      variant = 'instanced';
      const inst = this.ensureInstances(gpu, node, instanceCount);
      vertexBuffers.push(inst.matrices.handle, inst.colors.handle, inst.uvRects.handle);
    } else if (isKind(node, 'skinnedMesh')) {
      variant = 'skinned';
      vertexBuffers.push(this.ensureSkinVertices(gpu, node.joints), this.ensureSkinVertices(gpu, node.weights));
      this.drawDataU32[start + 50] = this.boneRows.add(bodies ?? [node]);
      this.drawDataU32[start + 51] = node.boneCount + 1;
    }

    const depthTest = mode === 'normal' && material.depthTest && material.kind !== 'xray';
    const blended =
      mode === 'outlineRim' ||
      material.transparent ||
      material.opacity < 1 ||
      material.kind === 'physicalGlass' ||
      material.kind === 'sprite' ||
      material.kind === 'xray';
    return {
      pipeline: this.ensurePipeline(gpu, resources, {
        vertexEntryPoint: `vs_${variant}`,
        fragmentEntryPoint: isOutline ? 'fs_outline' : 'fs_mesh',
        variant,
        lineList: false,
        cull: !isOutline && !material.doubleSide && !billboard,
        blend: !blended || mode === 'outlineMask' ? 'none' : material.premultipliedAlpha ? 'premultiplied' : 'straight',
        depthTest,
        depthWrite: mode === 'normal' && material.depthWrite,
        depthBias: mode === 'normal' ? material.polygonOffset : 0,
        stencil: mode === 'outlineMask' ? 'mark' : mode === 'outlineRim' ? 'outsideMark' : 'ignore',
      }),
      uniformOffset: start * 4,
      textures: this.ensureTextureGroup(gpu, resources, material),
      isSkinned: variant === 'skinned',
      vertexBuffers,
      indexBuffer: geo.indices?.handle ?? null,
      first,
      count,
      instanceCount,
    };
  }

  /** Fills one `DrawUniforms` slot and returns its index in 32-bit words. */
  private writeMeshUniforms(
    node: DrawableNode3D,
    mode: DrawMode,
    billboard: boolean,
    fog: boolean,
    hasVertexColors: boolean,
  ): number {
    const { material } = node;
    const start = this.reserveDrawUniforms();
    const data = this.drawData;
    data.set(node.worldMatrix, start);
    data.set(material.color, start + 16);
    data[start + 19] = material.opacity;
    for (let c = 0; c < 3; c++) {
      data[start + 20 + c] = material.emissive[c]! * material.emissiveIntensity;
    }
    data[start + 23] = material.alphaTest;
    data[start + 24] = material.roughness;
    data[start + 25] = material.metalness;
    data[start + 26] = node.kind === 'sprite' ? node.rotationZ : 0;
    data[start + 27] = mode === 'outlineRim' ? OUTLINE_WIDTH : 0;
    data[start + 28] = material.glint;
    data[start + 29] = material.glintOpacity;
    data[start + 30] = material.glintSharpness;
    const uvSource = material.map ?? material.alphaMap;
    data.set(uvSource?.repeat ?? [1, 1], start + 32);
    data.set(uvSource?.offset ?? [0, 0], start + 34);
    data.set(material.overlayColor, start + 36);
    data.set(material.overlayWorldSize, start + 40);
    if (mode === 'outlineRim' && node.kind !== 'sprite' && node.outlineColor) {
      data.set(node.outlineColor, start + 44);
    }

    let kind = KIND_LIT;
    if (
      node.kind === 'sprite' ||
      material.kind === 'sprite' ||
      material.kind === 'xray' ||
      material.kind === 'basic'
    ) {
      kind = KIND_UNLIT;
    } else if (material.kind === 'physicalGlass') {
      kind = KIND_GLASS;
    }
    let flags = 0;
    if (material.vertexColors && hasVertexColors) flags |= FLAG_VERTEX_COLORS;
    if (material.doubleSide) flags |= FLAG_DOUBLE_SIDE;
    if (material.toonSteps) flags |= FLAG_TOON_STEPS;
    if (material.useAo) flags |= FLAG_USE_AO;
    if (material.sizeAttenuation) flags |= FLAG_SIZE_ATTENUATION;
    if (billboard) flags |= FLAG_BILLBOARD;
    if (fog) flags |= FLAG_FOG;
    if (material.overlayMaskMap) flags |= FLAG_OVERLAY;
    this.drawDataU32[start + 48] = kind;
    this.drawDataU32[start + 49] = flags;
    return start;
  }

  private ensurePipeline(gpu: GpuDevice, resources: PassResources, state: PipelineState): GpuPipelineHandle {
    const key = Object.values(state).join(':');
    const existing = this.pipelines.get(key);
    if (existing !== undefined) return existing;

    const { RED, GREEN, BLUE } = GpuColorWrite;
    const bindGroupLayouts = [resources.sceneLayout, resources.drawLayout];
    if (state.variant !== 'positionOnly') bindGroupLayouts.push(resources.textureLayout);
    if (state.variant === 'skinned') bindGroupLayouts.push(resources.boneLayout);
    const pipeline = gpu.createRenderPipeline({
      label: `scene-3d:${key}`,
      shader: resources.shader,
      vertexEntryPoint: state.vertexEntryPoint,
      fragmentEntryPoint: state.fragmentEntryPoint,
      vertexBuffers: VERTEX_LAYOUTS[state.variant],
      bindGroupLayouts,
      topology: state.lineList ? 'line-list' : 'triangle-list',
      cullMode: state.cull ? 'back' : 'none',
      colorFormat: gpu.preferredFormat,
      colorWriteMask: state.stencil === 'mark' ? 0 : RED | GREEN | BLUE,
      blend: BLEND_STATES[state.blend],
      depthFormat: DEPTH_FORMAT,
      depthCompare: state.depthTest ? 'less-equal' : 'always',
      depthWriteEnabled: state.depthWrite,
      depthBias: Math.round(state.depthBias),
      depthBiasSlopeScale: state.depthBias,
      stencil:
        state.stencil === 'mark'
          ? { compare: 'always', passOp: 'replace' }
          : state.stencil === 'outsideMark'
            ? { compare: 'not-equal' }
            : undefined,
      sampleCount: this.sampleCount,
    });
    this.pipelines.set(key, pipeline);
    return pipeline;
  }

  // -------------------------------------------------------------------------
  // GPU copies of scene data
  // -------------------------------------------------------------------------

  /** Uploads `data`, reusing `existing` when it is large enough. */
  private upload(
    gpu: GpuDevice,
    label: string,
    existing: GrowableBuffer | null,
    data: Float32Array | Uint32Array,
    usage: number,
  ): GrowableBuffer {
    let buffer = existing;
    if (!buffer || buffer.size < data.byteLength) {
      const size = Math.max(16, data.byteLength);
      const handle = gpu.createBuffer({ label: `scene-3d:${label}`, size, usage: usage | GpuBufferUsage.COPY_DST });
      if (buffer) {
        gpu.destroyBuffer(buffer.handle);
        buffer.handle = handle;
        buffer.size = size;
      } else {
        buffer = { handle, size };
      }
    }
    if (data.byteLength > 0) gpu.writeBuffer(buffer.handle, data);
    return buffer;
  }

  private ensureZeroVertices(gpu: GpuDevice, vertexCount: number): GpuBufferHandle {
    const size = Math.max(1, vertexCount) * 16;
    if (!this.zeroVertices || this.zeroVertices.size < size) {
      const grown = Math.max(size, (this.zeroVertices?.size ?? 0) * 2);
      if (this.zeroVertices) this.outgrownZeroVertices.push(this.zeroVertices.handle);
      this.zeroVertices = {
        handle: gpu.createBuffer({ label: 'scene-3d:zero-vertices', size: grown, usage: GpuBufferUsage.VERTEX }),
        size: grown,
      };
    }
    return this.zeroVertices.handle;
  }

  private ensureGeometry(gpu: GpuDevice, geometry: Geometry3D): GeometryGpu {
    const cached = this.geometries.get(geometry);
    if (cached && cached.version === geometry.version) {
      cached.lastUsedExecute = this.executeCount;
      return cached;
    }
    const { VERTEX, INDEX } = GpuBufferUsage;
    const { positions, normals, uvs, aoUvs, colors, indices, vertexCount } = geometry;
    const rgba = colors && geometry.colorComponents === 3 ? expandRgbToRgba(colors) : colors;
    const attribute = (
      name: 'normals' | 'uvs' | 'aoUvs' | 'colors',
      data: Float32Array | undefined,
      components: number,
    ): GrowableBuffer | null =>
      data && data.length >= vertexCount * components
        ? this.upload(gpu, name, cached?.[name] ?? null, data, VERTEX)
        : null;
    const gpuGeometry: GeometryGpu = {
      version: geometry.version,
      lastUsedExecute: this.executeCount,
      positions: this.upload(gpu, 'positions', cached?.positions ?? null, positions, VERTEX),
      normals: attribute('normals', normals, 3),
      uvs: attribute('uvs', uvs, 2),
      aoUvs: attribute('aoUvs', aoUvs, 2),
      colors: attribute('colors', rgba, 4),
      indices: indices ? this.upload(gpu, 'indices', cached?.indices ?? null, indices, INDEX) : null,
    };
    if (cached) {
      for (const name of ['normals', 'uvs', 'aoUvs', 'colors', 'indices'] as const) {
        if (cached[name] && !gpuGeometry[name]) gpu.destroyBuffer(cached[name].handle);
      }
    }
    this.geometries.set(geometry, gpuGeometry);
    return gpuGeometry;
  }

  private ensureInstances(gpu: GpuDevice, node: InstancedMeshNode3D, count: number): InstancesGpu {
    const cached = this.instances.get(node);
    if (cached && cached.version === node.instanceVersion && cached.uploadedCount >= count) {
      cached.lastUsedExecute = this.executeCount;
      return cached;
    }
    const { VERTEX } = GpuBufferUsage;
    const upload = (label: string, existing: GrowableBuffer | undefined, data: Float32Array, stride: number) =>
      this.upload(gpu, label, existing ?? null, data.subarray(0, count * stride), VERTEX);
    const instances: InstancesGpu = {
      version: node.instanceVersion,
      uploadedCount: count,
      lastUsedExecute: this.executeCount,
      matrices: upload('instance-matrices', cached?.matrices, node.instanceMatrices, 16),
      colors: upload('instance-colors', cached?.colors, node.instanceColors, 4),
      uvRects: upload('instance-uv-rects', cached?.uvRects, node.instanceUvRects, 4),
    };
    this.instances.set(node, instances);
    return instances;
  }

  private ensureSkinVertices(gpu: GpuDevice, data: Float32Array): GpuBufferHandle {
    let entry = this.skinVertices.get(data);
    if (!entry) {
      entry = {
        lastUsedExecute: this.executeCount,
        buffer: this.upload(gpu, 'skin-vertices', null, data, GpuBufferUsage.VERTEX),
      };
      this.skinVertices.set(data, entry);
    }
    entry.lastUsedExecute = this.executeCount;
    return entry.buffer.handle;
  }

  private ensureLines(gpu: GpuDevice, node: LineSegmentsNode3D): LinesGpu {
    const cached = this.lines.get(node);
    if (cached && cached.version === node.version) {
      cached.lastUsedExecute = this.executeCount;
      return cached;
    }
    const lines: LinesGpu = {
      version: node.version,
      lastUsedExecute: this.executeCount,
      positions: this.upload(gpu, 'lines', cached?.positions ?? null, node.positions, GpuBufferUsage.VERTEX),
    };
    this.lines.set(node, lines);
    return lines;
  }

  private ensureTexture(
    gpu: GpuDevice,
    texture: Texture3D,
  ): { texture: GpuTextureHandle; sampler: GpuSamplerHandle } {
    const sampler = this.ensureSampler(gpu, texture);
    const { source } = texture;
    if (source.kind === 'gpu') return { texture: source.texture, sampler };
    const cached = this.textures.get(texture);
    if (cached && cached.version === texture.version) {
      cached.lastUsedExecute = this.executeCount;
      return { texture: cached.texture, sampler };
    }

    const { data, width, height, format } = readTexels(source, texture.flipY);
    const hasMips = format === 'rgba8unorm' && !texture.nearest && width > 1 && height > 1;
    const mipLevelCount = hasMips ? Math.floor(Math.log2(Math.max(width, height))) + 1 : 1;
    const reusable =
      cached &&
      cached.width === width &&
      cached.height === height &&
      cached.format === format &&
      cached.mipLevelCount === mipLevelCount;
    if (cached && !reusable) gpu.destroyTexture(cached.texture);
    const handle = reusable
      ? cached.texture
      : gpu.createTexture({
          label: 'scene-3d:texture',
          width,
          height,
          mipLevelCount,
          format,
          usage: GpuTextureUsage.TEXTURE_BINDING | GpuTextureUsage.COPY_DST,
        });

    let level = data;
    let levelWidth = width;
    let levelHeight = height;
    for (let mip = 0; mip < mipLevelCount; mip++) {
      if (mip > 0) {
        level = halveRgba(level, levelWidth, levelHeight);
        levelWidth = Math.max(1, levelWidth >> 1);
        levelHeight = Math.max(1, levelHeight >> 1);
      }
      const bytesPerRow = format === 'r8unorm' ? levelWidth : levelWidth * 4;
      gpu.writeTexture(handle, level, levelWidth, levelHeight, bytesPerRow, mip);
    }
    this.textures.set(texture, {
      version: texture.version,
      lastUsedExecute: this.executeCount,
      texture: handle,
      width,
      height,
      mipLevelCount,
      format,
    });
    return { texture: handle, sampler };
  }

  private ensureSampler(gpu: GpuDevice, texture: Texture3D): GpuSamplerHandle {
    const filter = texture.nearest ? 'nearest' : 'linear';
    const address = texture.wrapRepeat ? 'repeat' : 'clamp-to-edge';
    const key = `${filter}:${address}`;
    let sampler = this.samplers.get(key);
    if (sampler === undefined) {
      sampler = gpu.createSampler({
        label: `scene-3d:${key}`,
        magFilter: filter,
        minFilter: filter,
        mipmapFilter: filter,
        addressModeU: address,
        addressModeV: address,
      });
      this.samplers.set(key, sampler);
    }
    return sampler;
  }

  private ensureTextureGroup(gpu: GpuDevice, resources: PassResources, material: Material3D): GpuBindGroupHandle {
    const bound = [material.map, material.alphaMap, material.overlayMaskMap].map((texture) =>
      this.ensureTexture(gpu, texture ?? this.white),
    );
    const key = bound.map(({ texture, sampler }) => `${texture}:${sampler}`).join('|');
    const cached = this.textureGroups.get(key);
    if (cached) {
      cached.lastUsedExecute = this.executeCount;
      return cached.bindGroup;
    }
    const bindGroup = gpu.createBindGroup({
      label: 'scene-3d:textures',
      layout: resources.textureLayout,
      entries: bound.flatMap(({ texture, sampler }, slot) => [
        { binding: slot * 2, resource: { type: 'texture' as const, texture } },
        { binding: slot * 2 + 1, resource: { type: 'sampler' as const, sampler } },
      ]),
    });
    this.textureGroups.set(key, { bindGroup, lastUsedExecute: this.executeCount });
    return bindGroup;
  }

  /** Frees the GPU copies last drawn by an `execute` before the given one. They are uploaded again if drawn later. */
  private releaseUnusedSince(gpu: GpuDevice, executeCount: number): void {
    const destroyAll = (buffers: readonly (GrowableBuffer | null)[]): void => {
      for (const buffer of buffers) if (buffer) gpu.destroyBuffer(buffer.handle);
    };
    for (const [geometry, entry] of this.geometries) {
      if (entry.lastUsedExecute >= executeCount) continue;
      destroyAll([entry.positions, entry.normals, entry.uvs, entry.aoUvs, entry.colors, entry.indices]);
      this.geometries.delete(geometry);
    }
    for (const [node, entry] of this.instances) {
      if (entry.lastUsedExecute >= executeCount) continue;
      destroyAll([entry.matrices, entry.colors, entry.uvRects]);
      this.instances.delete(node);
    }
    for (const [data, entry] of this.skinVertices) {
      if (entry.lastUsedExecute >= executeCount) continue;
      gpu.destroyBuffer(entry.buffer.handle);
      this.skinVertices.delete(data);
    }
    for (const [node, entry] of this.lines) {
      if (entry.lastUsedExecute >= executeCount) continue;
      gpu.destroyBuffer(entry.positions.handle);
      this.lines.delete(node);
    }
    for (const [key, entry] of this.textureGroups) {
      if (entry.lastUsedExecute >= executeCount) continue;
      gpu.destroyBindGroup(entry.bindGroup);
      this.textureGroups.delete(key);
    }
    for (const [texture, entry] of this.textures) {
      if (entry.lastUsedExecute >= executeCount) continue;
      gpu.destroyTexture(entry.texture);
      this.textures.delete(texture);
    }
  }
}

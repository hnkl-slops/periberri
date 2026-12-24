/**
 * 3D RenderPasses:
 * - `Mesh3DPass`: level boxes, terrain meshes, and sorted translucent glazing with Hybrid AO.
 * - `SkinnedMeshPass`: Instanced Skinning + Morph Targets + Toon Outline
 *   using `storage<read>` bone matrix & morph weight buffers indexed by `@builtin(instance_index)`
 *   -> `batchSlot`, with per-pass visibility lists (`'main' | 'mirror' | 'shadow'`).
 */

import {
  mat4,
  mat4Identity,
  mat4LookAt,
  mat4Multiply,
  mat4Perspective,
  vec3,
  type Mat4,
  type Vec3,
  type VecLike,
} from '@periberri/core';
import {
  GpuBufferUsage,
  GpuShaderStage,
  GpuTextureUsage,
  type GpuBindGroupHandle,
  type GpuBindGroupLayoutHandle,
  type GpuBufferHandle,
  type GpuDevice,
  type GpuPipelineHandle,
  type GpuSamplerHandle,
  type GpuShaderHandle,
  type GpuTextureHandle,
} from '@periberri/hal';
import type { RenderPass, RenderPassContext } from './graph.ts';
import type { HybridAoPass } from './hybridAo.ts';
import { HYBRID_AO_UNIFORM_BYTES } from './hybridAo.ts';
import { blendStateForMode } from './passes2d.ts';
import { MESH_3D_WGSL, SKINNED_MESH_WGSL } from './shaders.ts';

// ---------------------------------------------------------------------------
// 3D Camera
// ---------------------------------------------------------------------------

export class Camera3D {
  readonly eye: Vec3 = vec3(0, 2, 5);
  readonly target: Vec3 = vec3(0, 0, 0);
  readonly up: Vec3 = vec3(0, 1, 0);
  fovYRad = (60 * Math.PI) / 180;
  near = 0.1;
  far = 500;

  readonly viewMatrix: Mat4 = mat4();
  readonly projMatrix: Mat4 = mat4();
  readonly viewProjMatrix: Mat4 = mat4();

  setLookAt(eye: VecLike, target: VecLike, up: VecLike = [0, 1, 0]): void {
    this.eye[0] = eye[0]!;
    this.eye[1] = eye[1]!;
    this.eye[2] = eye[2]!;
    this.target[0] = target[0]!;
    this.target[1] = target[1]!;
    this.target[2] = target[2]!;
    this.up[0] = up[0]!;
    this.up[1] = up[1]!;
    this.up[2] = up[2]!;
  }

  updateMatrices(aspect: number): Mat4 {
    mat4LookAt(this.viewMatrix, this.eye, this.target, this.up);
    mat4Perspective(this.projMatrix, this.fovYRad, Math.max(0.01, aspect), this.near, this.far);
    mat4Multiply(this.viewProjMatrix, this.projMatrix, this.viewMatrix);
    return this.viewProjMatrix;
  }
}

// ---------------------------------------------------------------------------
// Mesh3DPass (Level boxes, terrain, translucent glazing + Hybrid AO)
// ---------------------------------------------------------------------------

/** Interleaved vertex stride: position(3) + normal(3) + uv(2) + aoUv(2) = 10 floats = 40 bytes. */
const MESH3D_VERTEX_FLOATS = 10;
const MESH3D_VERTEX_BYTES = MESH3D_VERTEX_FLOATS * 4;

export interface StaticMeshGeometry {
  /** Interleaved `pos(3), normal(3), uv(2), aoUv(2)`. */
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
}

export interface Mesh3DEntry {
  readonly id: string;
  readonly geometry: StaticMeshGeometry;
  readonly modelMatrix?: Mat4;
  readonly baseColor?: readonly [number, number, number, number];
  readonly useAoAtlas?: boolean;
  readonly translucent?: boolean;
  readonly xray?: boolean;
  readonly center?: readonly [number, number, number];
  readonly panelGridScale?: number;
  readonly fresnelGlint?: number;
}

/** Builds a 24-vertex box geometry matching standard 6-face order (+X, -X, +Y, -Y, +Z, -Z). */
export function createBoxMeshGeometry(
  min: readonly [number, number, number],
  max: readonly [number, number, number],
  faceAoUvs?: Float32Array,
  faceUvOffset = 0,
): StaticMeshGeometry {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const faces: {
    normal: [number, number, number];
    corners: [number, number, number][];
  }[] = [
    {
      normal: [1, 0, 0],
      corners: [
        [x1, y0, z0],
        [x1, y1, z0],
        [x1, y0, z1],
        [x1, y1, z1],
      ],
    },
    {
      normal: [-1, 0, 0],
      corners: [
        [x0, y0, z1],
        [x0, y1, z1],
        [x0, y0, z0],
        [x0, y1, z0],
      ],
    },
    {
      normal: [0, 1, 0],
      corners: [
        [x0, y1, z0],
        [x0, y1, z1],
        [x1, y1, z0],
        [x1, y1, z1],
      ],
    },
    {
      normal: [0, -1, 0],
      corners: [
        [x0, y0, z1],
        [x0, y0, z0],
        [x1, y0, z1],
        [x1, y0, z0],
      ],
    },
    {
      normal: [0, 0, 1],
      corners: [
        [x0, y0, z1],
        [x1, y0, z1],
        [x0, y1, z1],
        [x1, y1, z1],
      ],
    },
    {
      normal: [0, 0, -1],
      corners: [
        [x1, y0, z0],
        [x0, y0, z0],
        [x1, y1, z0],
        [x0, y1, z0],
      ],
    },
  ];

  const vertices = new Float32Array(24 * MESH3D_VERTEX_FLOATS);
  const indices = new Uint32Array(36);
  const stdUv: [number, number][] = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ];

  for (let f = 0; f < 6; f++) {
    const face = faces[f]!;
    for (let c = 0; c < 4; c++) {
      const vIdx = f * 4 + c;
      const o = vIdx * MESH3D_VERTEX_FLOATS;
      const p = face.corners[c]!;
      vertices[o + 0] = p[0];
      vertices[o + 1] = p[1];
      vertices[o + 2] = p[2];
      vertices[o + 3] = face.normal[0];
      vertices[o + 4] = face.normal[1];
      vertices[o + 5] = face.normal[2];
      vertices[o + 6] = stdUv[c]![0];
      vertices[o + 7] = stdUv[c]![1];
      if (faceAoUvs) {
        const aoOff = faceUvOffset + f * 8 + c * 2;
        vertices[o + 8] = faceAoUvs[aoOff] ?? 0;
        vertices[o + 9] = faceAoUvs[aoOff + 1] ?? 0;
      } else {
        vertices[o + 8] = 0;
        vertices[o + 9] = 0;
      }
    }
    const base = f * 4;
    const iOff = f * 6;
    indices[iOff + 0] = base + 0;
    indices[iOff + 1] = base + 1;
    indices[iOff + 2] = base + 2;
    indices[iOff + 3] = base + 2;
    indices[iOff + 4] = base + 1;
    indices[iOff + 5] = base + 3;
  }

  return { vertices, indices };
}

/** Builds a heightfield terrain mesh geometry from a `(cols x rows)` height array. */
export function createTerrainMeshGeometry(
  cols: number,
  rows: number,
  cellSize: number,
  heights: Float32Array,
  originX = 0,
  originZ = 0,
): StaticMeshGeometry {
  const vCount = cols * rows;
  const vertices = new Float32Array(vCount * MESH3D_VERTEX_FLOATS);
  for (let z = 0; z < rows; z++) {
    for (let x = 0; x < cols; x++) {
      const idx = z * cols + x;
      const h = heights[idx] ?? 0;
      const hL = heights[z * cols + Math.max(0, x - 1)] ?? h;
      const hR = heights[z * cols + Math.min(cols - 1, x + 1)] ?? h;
      const hD = heights[Math.max(0, z - 1) * cols + x] ?? h;
      const hU = heights[Math.min(rows - 1, z + 1) * cols + x] ?? h;
      const nx = hL - hR;
      const ny = 2 * cellSize;
      const nz = hD - hU;
      const len = Math.hypot(nx, ny, nz) || 1;
      const o = idx * MESH3D_VERTEX_FLOATS;
      vertices[o + 0] = originX + x * cellSize;
      vertices[o + 1] = h;
      vertices[o + 2] = originZ + z * cellSize;
      vertices[o + 3] = nx / len;
      vertices[o + 4] = ny / len;
      vertices[o + 5] = nz / len;
      vertices[o + 6] = x / Math.max(1, cols - 1);
      vertices[o + 7] = z / Math.max(1, rows - 1);
      vertices[o + 8] = 0;
      vertices[o + 9] = 0;
    }
  }
  const quads = Math.max(0, cols - 1) * Math.max(0, rows - 1);
  const indices = new Uint32Array(quads * 6);
  let ptr = 0;
  for (let z = 0; z < rows - 1; z++) {
    for (let x = 0; x < cols - 1; x++) {
      const a = z * cols + x;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = d;
    }
  }
  return { vertices, indices };
}

/**
 * Builds an upright capsule mesh geometry grounded at `y = 0` with top at `y = totalHeight`,
 * matching `Mesh3DPass`'s interleaved `pos(3), normal(3), uv(2), aoUv(2)` layout.
 */
export function createCapsuleMeshGeometry(
  radius = 0.38,
  totalHeight = 1.75,
  radialSegments = 16,
  capRings = 6,
): StaticMeshGeometry {
  const segs = Math.max(4, Math.floor(radialSegments));
  const rings = Math.max(2, Math.floor(capRings));
  const h = Math.max(0.02, totalHeight);
  const r = Math.max(0.01, Math.min(radius, h * 0.5));
  const botCy = r;
  const topCy = h - r;

  interface RingSpec {
    readonly y: number;
    readonly ringR: number;
    readonly ny: number;
    readonly nHoriz: number;
    readonly v: number;
  }

  const ringSpecs: RingSpec[] = [];
  // Bottom hemisphere: south pole (-PI/2) -> bottom equator (0)
  for (let i = 0; i <= rings; i++) {
    const phi = -Math.PI * 0.5 + (i / rings) * (Math.PI * 0.5);
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    const y = botCy + r * sinP;
    ringSpecs.push({ y, ringR: r * cosP, ny: sinP, nHoriz: cosP, v: y / h });
  }
  // Top hemisphere: top equator (0) -> north pole (+PI/2)
  for (let i = 0; i <= rings; i++) {
    const phi = (i / rings) * (Math.PI * 0.5);
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    const y = topCy + r * sinP;
    ringSpecs.push({ y, ringR: r * cosP, ny: sinP, nHoriz: cosP, v: y / h });
  }

  const ringCount = ringSpecs.length;
  const cols = segs + 1;
  const vertices = new Float32Array(ringCount * cols * MESH3D_VERTEX_FLOATS);

  for (let row = 0; row < ringCount; row++) {
    const spec = ringSpecs[row]!;
    for (let col = 0; col < cols; col++) {
      const u = col / segs;
      const theta = u * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);

      const nx = spec.nHoriz * cosT;
      const ny = spec.ny;
      const nz = spec.nHoriz * sinT;
      const nLen = Math.hypot(nx, ny, nz) || 1;

      const o = (row * cols + col) * MESH3D_VERTEX_FLOATS;
      vertices[o + 0] = spec.ringR * cosT;
      vertices[o + 1] = spec.y;
      vertices[o + 2] = spec.ringR * sinT;
      vertices[o + 3] = nx / nLen;
      vertices[o + 4] = ny / nLen;
      vertices[o + 5] = nz / nLen;
      vertices[o + 6] = u;
      vertices[o + 7] = spec.v;
      vertices[o + 8] = 0;
      vertices[o + 9] = 0;
    }
  }

  const quadCount = (ringCount - 1) * segs;
  const indices = new Uint32Array(quadCount * 6);
  let ptr = 0;
  for (let row = 0; row < ringCount - 1; row++) {
    for (let col = 0; col < segs; col++) {
      const a = row * cols + col;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      // Outward CCW winding
      indices[ptr++] = a;
      indices[ptr++] = c;
      indices[ptr++] = b;
      indices[ptr++] = b;
      indices[ptr++] = c;
      indices[ptr++] = d;
    }
  }

  return { vertices, indices };
}

/**
 * Merges multiple `StaticMeshGeometry` parts into a single vertex + index buffer
 * so thousands of static architectural boxes sharing a material draw in 1 GPU call.
 */
export function mergeStaticMeshGeometries(parts: readonly StaticMeshGeometry[]): StaticMeshGeometry {
  let totalVertFloats = 0;
  let totalIndices = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    totalVertFloats += p.vertices.length;
    totalIndices += p.indices.length;
  }
  const vertices = new Float32Array(totalVertFloats);
  const indices = new Uint32Array(totalIndices);
  let vFloatOffset = 0;
  let vCountOffset = 0;
  let iOffset = 0;
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i]!;
    vertices.set(p.vertices, vFloatOffset);
    const srcIdx = p.indices;
    for (let k = 0; k < srcIdx.length; k++) {
      indices[iOffset + k] = srcIdx[k]! + vCountOffset;
    }
    vFloatOffset += p.vertices.length;
    vCountOffset += p.vertices.length / MESH3D_VERTEX_FLOATS;
    iOffset += srcIdx.length;
  }
  return { vertices, indices };
}

/**
 * Builds an upright capped cylinder/frustum mesh grounded at `y = 0` with top at `y = height`.
 */
export function createCylinderMeshGeometry(
  radiusTop = 0.5,
  radiusBottom = 0.5,
  height = 1,
  radialSegments = 16,
): StaticMeshGeometry {
  const segs = Math.max(4, Math.floor(radialSegments));
  const h = Math.max(0.005, height);
  const rTop = Math.max(0.0, radiusTop);
  const rBot = Math.max(0.0, radiusBottom);
  const cols = segs + 1;
  // Side (2 rows * cols) + top cap (center + cols) + bottom cap (center + cols)
  const sideVerts = 2 * cols;
  const capVerts = 1 + cols;
  const totalVerts = sideVerts + capVerts * 2;
  const vertices = new Float32Array(totalVerts * MESH3D_VERTEX_FLOATS);

  const slopeY = (rBot - rTop) / h;
  for (let row = 0; row < 2; row++) {
    const y = row === 0 ? 0 : h;
    const r = row === 0 ? rBot : rTop;
    for (let col = 0; col < cols; col++) {
      const u = col / segs;
      const theta = u * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const nLen = Math.hypot(cosT, slopeY, sinT) || 1;
      const o = (row * cols + col) * MESH3D_VERTEX_FLOATS;
      vertices[o + 0] = r * cosT;
      vertices[o + 1] = y;
      vertices[o + 2] = r * sinT;
      vertices[o + 3] = cosT / nLen;
      vertices[o + 4] = slopeY / nLen;
      vertices[o + 5] = sinT / nLen;
      vertices[o + 6] = u;
      vertices[o + 7] = row;
    }
  }

  // Top cap
  const topCenterIdx = sideVerts;
  {
    const o = topCenterIdx * MESH3D_VERTEX_FLOATS;
    vertices[o + 1] = h;
    vertices[o + 4] = 1;
    vertices[o + 6] = 0.5;
    vertices[o + 7] = 0.5;
    for (let col = 0; col < cols; col++) {
      const theta = (col / segs) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const vo = (topCenterIdx + 1 + col) * MESH3D_VERTEX_FLOATS;
      vertices[vo + 0] = rTop * cosT;
      vertices[vo + 1] = h;
      vertices[vo + 2] = rTop * sinT;
      vertices[vo + 4] = 1;
      vertices[vo + 6] = 0.5 + 0.5 * cosT;
      vertices[vo + 7] = 0.5 + 0.5 * sinT;
    }
  }

  // Bottom cap
  const botCenterIdx = topCenterIdx + capVerts;
  {
    const o = botCenterIdx * MESH3D_VERTEX_FLOATS;
    vertices[o + 4] = -1;
    vertices[o + 6] = 0.5;
    vertices[o + 7] = 0.5;
    for (let col = 0; col < cols; col++) {
      const theta = (col / segs) * Math.PI * 2;
      const cosT = Math.cos(theta);
      const sinT = Math.sin(theta);
      const vo = (botCenterIdx + 1 + col) * MESH3D_VERTEX_FLOATS;
      vertices[vo + 0] = rBot * cosT;
      vertices[vo + 1] = 0;
      vertices[vo + 2] = rBot * sinT;
      vertices[vo + 4] = -1;
      vertices[vo + 6] = 0.5 + 0.5 * cosT;
      vertices[vo + 7] = 0.5 + 0.5 * sinT;
    }
  }

  const indices = new Uint32Array(segs * 6 + segs * 3 * 2);
  let ptr = 0;
  for (let col = 0; col < segs; col++) {
    const a = col;
    const b = col + 1;
    const c = cols + col;
    const d = cols + col + 1;
    indices[ptr++] = a;
    indices[ptr++] = c;
    indices[ptr++] = b;
    indices[ptr++] = b;
    indices[ptr++] = c;
    indices[ptr++] = d;
  }
  for (let col = 0; col < segs; col++) {
    indices[ptr++] = topCenterIdx;
    indices[ptr++] = topCenterIdx + 1 + col + 1;
    indices[ptr++] = topCenterIdx + 1 + col;
  }
  for (let col = 0; col < segs; col++) {
    indices[ptr++] = botCenterIdx;
    indices[ptr++] = botCenterIdx + 1 + col;
    indices[ptr++] = botCenterIdx + 1 + col + 1;
  }

  return { vertices, indices };
}

interface UploadedMesh3D {
  entry: Mesh3DEntry;
  readonly vertexBuffer: GpuBufferHandle;
  readonly indexBuffer: GpuBufferHandle;
  readonly indexCount: number;
  readonly objectUniformBuffer: GpuBufferHandle;
  readonly objectBindGroup: GpuBindGroupHandle;
  visible: boolean;
}

export class Mesh3DPass implements RenderPass {
  readonly name: string;
  enabled = true;
  order: number;

  readonly camera: Camera3D;
  sunDirection: [number, number, number] = [0.4, 0.85, 0.35];
  ambientLight = 0.35;
  clearColor = { r: 0.1, g: 0.12, b: 0.16, a: 1 };
  fogColor: [number, number, number] = [0.827, 0.89, 0.945];
  fogNear = 140;
  fogFar = 0; // 0 = disabled by default

  private readonly pendingAdds: Mesh3DEntry[] = [];
  private readonly meshes = new Map<string, UploadedMesh3D>();
  private readonly hybridAoPass: HybridAoPass | null;

  private shader: GpuShaderHandle | null = null;
  private opaquePipeline: GpuPipelineHandle | null = null;
  private translucentPipeline: GpuPipelineHandle | null = null;
  private xrayPipeline: GpuPipelineHandle | null = null;
  private sceneUniformBuffer: GpuBufferHandle | null = null;
  private fallbackAoUniformBuffer: GpuBufferHandle | null = null;
  private fallbackAoTexture: GpuTextureHandle | null = null;
  private fallbackAoSampler: GpuSamplerHandle | null = null;

  private readonly sceneUniformData = new Float32Array(32);
  private readonly objectUniformScratch = new Float32Array(24);
  private readonly identityMat = mat4Identity(mat4());

  lastOpaqueDraws = 0;
  lastTranslucentDraws = 0;
  lastXrayDraws = 0;

  constructor(camera = new Camera3D(), hybridAoPass: HybridAoPass | null = null, name = 'mesh-3d', order = 20) {
    this.name = name;
    this.order = order;
    this.camera = camera;
    this.hybridAoPass = hybridAoPass;
  }

  addMesh(entry: Mesh3DEntry): void {
    this.pendingAdds.push(entry);
  }

  hasMesh(id: string): boolean {
    return this.meshes.has(id) || this.pendingAdds.some((p) => p.id === id);
  }

  setMeshVisible(id: string, visible: boolean): void {
    const existing = this.meshes.get(id);
    if (existing) existing.visible = visible;
  }

  /** Fast O(1) in-place update of a mesh's transform, color, or sort center without buffer reallocation. */
  updateMeshTransform(
    id: string,
    patch: {
      modelMatrix?: Mat4;
      baseColor?: readonly [number, number, number, number];
      center?: readonly [number, number, number];
      visible?: boolean;
    },
  ): boolean {
    const clonedMatrix = patch.modelMatrix
      ? (new Float32Array(patch.modelMatrix) as Mat4)
      : undefined;
    const existing = this.meshes.get(id);
    if (existing) {
      existing.entry = {
        ...existing.entry,
        ...(clonedMatrix ? { modelMatrix: clonedMatrix } : {}),
        ...(patch.baseColor ? { baseColor: patch.baseColor } : {}),
        ...(patch.center ? { center: patch.center } : {}),
      };
      if (patch.visible !== undefined) existing.visible = patch.visible;
      return true;
    }
    const pendingIdx = this.pendingAdds.findIndex((p) => p.id === id);
    if (pendingIdx >= 0) {
      const prev = this.pendingAdds[pendingIdx]!;
      this.pendingAdds[pendingIdx] = {
        ...prev,
        ...(clonedMatrix ? { modelMatrix: clonedMatrix } : {}),
        ...(patch.baseColor ? { baseColor: patch.baseColor } : {}),
        ...(patch.center ? { center: patch.center } : {}),
      };
      return true;
    }
    return false;
  }

  /** Rewrites vertex data in place (e.g. folding broken glass pane vertices without rebuilding the mesh). */
  updateMeshVertices(gpu: GpuDevice, id: string, vertices: Float32Array, byteOffset = 0): boolean {
    const existing = this.meshes.get(id);
    if (!existing) return false;
    gpu.writeBuffer(existing.vertexBuffer, vertices, byteOffset);
    return true;
  }

  removeMesh(gpu: GpuDevice, id: string): void {
    const existing = this.meshes.get(id);
    if (!existing) return;
    gpu.destroyBuffer(existing.vertexBuffer);
    gpu.destroyBuffer(existing.indexBuffer);
    gpu.destroyBuffer(existing.objectUniformBuffer);
    gpu.destroyBindGroup(existing.objectBindGroup);
    this.meshes.delete(id);
  }

  setup(gpu: GpuDevice): void {
    this.shader = gpu.createShaderModule({ label: `${this.name}:shader`, code: MESH_3D_WGSL });
    this.sceneUniformBuffer = gpu.createBuffer({
      label: `${this.name}:scene-uniforms`,
      size: this.sceneUniformData.byteLength,
      usage: GpuBufferUsage.UNIFORM | GpuBufferUsage.COPY_DST,
    });
    this.fallbackAoUniformBuffer = gpu.createBuffer({
      label: `${this.name}:fallback-ao-uniform`,
      size: HYBRID_AO_UNIFORM_BYTES,
      usage: GpuBufferUsage.UNIFORM | GpuBufferUsage.COPY_DST,
    });
    this.fallbackAoTexture = gpu.createTexture({
      label: `${this.name}:fallback-ao-tex`,
      width: 1,
      height: 1,
      format: 'r8unorm',
      usage: GpuTextureUsage.TEXTURE_BINDING | GpuTextureUsage.COPY_DST,
    });
    gpu.writeTexture(this.fallbackAoTexture, new Uint8Array([255]), 1, 1);
    this.fallbackAoSampler = gpu.createSampler({
      label: `${this.name}:fallback-ao-sampler`,
      magFilter: 'linear',
      minFilter: 'linear',
    });

    const vertexBuffers = [
      {
        arrayStride: MESH3D_VERTEX_BYTES,
        stepMode: 'vertex' as const,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' as const },
          { shaderLocation: 1, offset: 12, format: 'float32x3' as const },
          { shaderLocation: 2, offset: 24, format: 'float32x2' as const },
          { shaderLocation: 3, offset: 32, format: 'float32x2' as const },
        ],
      },
    ];

    this.opaquePipeline = gpu.createRenderPipeline({
      label: `${this.name}:opaque`,
      shader: this.shader,
      vertexEntryPoint: 'vs_main',
      fragmentEntryPoint: 'fs_main',
      colorFormat: gpu.preferredFormat,
      depthFormat: 'depth24plus',
      depthWriteEnabled: true,
      depthCompare: 'less',
      cullMode: 'back',
      vertexBuffers,
    });

    this.translucentPipeline = gpu.createRenderPipeline({
      label: `${this.name}:translucent`,
      shader: this.shader,
      vertexEntryPoint: 'vs_main',
      fragmentEntryPoint: 'fs_main',
      colorFormat: gpu.preferredFormat,
      blend: blendStateForMode('normal'),
      depthFormat: 'depth24plus',
      depthWriteEnabled: false,
      depthCompare: 'less',
      cullMode: 'none',
      vertexBuffers,
    });

    this.xrayPipeline = gpu.createRenderPipeline({
      label: `${this.name}:xray`,
      shader: this.shader,
      vertexEntryPoint: 'vs_main',
      fragmentEntryPoint: 'fs_main',
      colorFormat: gpu.preferredFormat,
      blend: blendStateForMode('normal'),
      depthFormat: 'depth24plus',
      depthWriteEnabled: false,
      depthCompare: 'always',
      cullMode: 'back',
      vertexBuffers,
    });
  }

  private flushPending(gpu: GpuDevice): void {
    while (this.pendingAdds.length > 0) {
      const entry = this.pendingAdds.shift()!;
      if (this.meshes.has(entry.id)) {
        this.removeMesh(gpu, entry.id);
      }
      const vertexBuffer = gpu.createBuffer({
        label: `${this.name}:vb:${entry.id}`,
        size: entry.geometry.vertices.byteLength,
        usage: GpuBufferUsage.VERTEX | GpuBufferUsage.COPY_DST,
      });
      gpu.writeBuffer(vertexBuffer, entry.geometry.vertices);

      const indexBuffer = gpu.createBuffer({
        label: `${this.name}:ib:${entry.id}`,
        size: entry.geometry.indices.byteLength,
        usage: GpuBufferUsage.INDEX | GpuBufferUsage.COPY_DST,
      });
      gpu.writeBuffer(indexBuffer, entry.geometry.indices);

      const objectUniformBuffer = gpu.createBuffer({
        label: `${this.name}:obj:${entry.id}`,
        size: this.objectUniformScratch.byteLength,
        usage: GpuBufferUsage.UNIFORM | GpuBufferUsage.COPY_DST,
      });

      const targetPipeline = entry.xray
        ? this.xrayPipeline!
        : entry.translucent
          ? this.translucentPipeline!
          : this.opaquePipeline!;

      const objectBindGroup = gpu.createBindGroup({
        label: `${this.name}:obj-bg:${entry.id}`,
        pipeline: targetPipeline,
        groupIndex: 1,
        entries: [{ binding: 0, resource: { type: 'buffer', buffer: objectUniformBuffer } }],
      });

      this.meshes.set(entry.id, {
        entry,
        vertexBuffer,
        indexBuffer,
        indexCount: entry.geometry.indices.length,
        objectUniformBuffer,
        objectBindGroup,
        visible: true,
      });
    }
  }

  execute(ctx: RenderPassContext): void {
    const { gpu, encoder, width, height } = ctx;
    this.flushPending(gpu);

    this.lastOpaqueDraws = 0;
    this.lastTranslucentDraws = 0;
    this.lastXrayDraws = 0;
    if (this.meshes.size === 0) return;

    const viewProj = this.camera.updateMatrices(width / Math.max(1, height));
    this.sceneUniformData.set(viewProj, 0);
    this.sceneUniformData[16] = this.sunDirection[0];
    this.sceneUniformData[17] = this.sunDirection[1];
    this.sceneUniformData[18] = this.sunDirection[2];
    this.sceneUniformData[19] = this.ambientLight;
    this.sceneUniformData[20] = this.camera.eye[0]!;
    this.sceneUniformData[21] = this.camera.eye[1]!;
    this.sceneUniformData[22] = this.camera.eye[2]!;
    this.sceneUniformData[23] = 0;
    this.sceneUniformData[24] = this.fogColor[0];
    this.sceneUniformData[25] = this.fogColor[1];
    this.sceneUniformData[26] = this.fogColor[2];
    this.sceneUniformData[27] = this.fogNear;
    this.sceneUniformData[28] = this.fogFar;
    this.sceneUniformData[29] = 0;
    this.sceneUniformData[30] = 0;
    this.sceneUniformData[31] = 0;
    gpu.writeBuffer(this.sceneUniformBuffer!, this.sceneUniformData);

    const aoUniform = this.hybridAoPass?.aoUniformBuffer ?? this.fallbackAoUniformBuffer!;
    const aoTex = this.hybridAoPass?.aoAtlasTexture ?? this.fallbackAoTexture!;
    const aoSampler = this.hybridAoPass?.aoAtlasSampler ?? this.fallbackAoSampler!;

    const opaque: UploadedMesh3D[] = [];
    const translucent: UploadedMesh3D[] = [];
    const xray: UploadedMesh3D[] = [];
    for (const m of this.meshes.values()) {
      if (!m.visible) continue;
      if (m.entry.xray) xray.push(m);
      else if (m.entry.translucent) translucent.push(m);
      else opaque.push(m);
    }

    // Back-to-front sort for translucent glazing
    if (translucent.length > 1) {
      const ex = this.camera.eye[0]!;
      const ey = this.camera.eye[1]!;
      const ez = this.camera.eye[2]!;
      const distSq = (m: UploadedMesh3D): number => {
        const c = m.entry.center ?? [0, 0, 0];
        const dx = c[0] - ex;
        const dy = c[1] - ey;
        const dz = c[2] - ez;
        return dx * dx + dy * dy + dz * dz;
      };
      translucent.sort((a, b) => distSq(b) - distSq(a));
    }

    const loadOp = ctx.clearedTargets.has(ctx.targetTexture) ? 'load' : 'clear';
    ctx.clearedTargets.add(ctx.targetTexture);

    const pass = encoder.beginRenderPass({
      label: this.name,
      colorAttachments: [
        {
          texture: ctx.targetTexture,
          loadOp,
          storeOp: 'store',
          clearValue: this.clearColor,
        },
      ],
      depthStencilAttachment: ctx.depthTexture
        ? {
            texture: ctx.depthTexture,
            depthLoadOp: loadOp,
            depthStoreOp: 'store',
            depthClearValue: 1.0,
          }
        : undefined,
    });

    const drawList = (list: readonly UploadedMesh3D[], pipeline: GpuPipelineHandle): number => {
      if (list.length === 0) return 0;
      const sceneBg = gpu.createBindGroup({
        label: `${this.name}:scene-bg`,
        pipeline,
        groupIndex: 0,
        entries: [
          { binding: 0, resource: { type: 'buffer', buffer: this.sceneUniformBuffer! } },
          { binding: 1, resource: { type: 'buffer', buffer: aoUniform } },
          { binding: 2, resource: { type: 'texture', texture: aoTex } },
          { binding: 3, resource: { type: 'sampler', sampler: aoSampler } },
        ],
      });
      ctx.afterSubmit(() => gpu.destroyBindGroup(sceneBg));
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, sceneBg);
      for (let i = 0; i < list.length; i++) {
        const item = list[i]!;
        const model = item.entry.modelMatrix ?? this.identityMat;
        const col = item.entry.baseColor ?? [0.85, 0.85, 0.85, 1];
        this.objectUniformScratch.set(model, 0);
        this.objectUniformScratch[16] = col[0];
        this.objectUniformScratch[17] = col[1];
        this.objectUniformScratch[18] = col[2];
        this.objectUniformScratch[19] = col[3];
        this.objectUniformScratch[20] = item.entry.useAoAtlas ? 1 : 0;
        this.objectUniformScratch[21] = item.entry.panelGridScale ?? 0;
        this.objectUniformScratch[22] = 0.5;
        this.objectUniformScratch[23] = item.entry.fresnelGlint ?? 0;
        gpu.writeBuffer(item.objectUniformBuffer, this.objectUniformScratch);

        pass.setBindGroup(1, item.objectBindGroup);
        pass.setVertexBuffer(0, item.vertexBuffer);
        pass.setIndexBuffer(item.indexBuffer, 'uint32');
        pass.drawIndexed(item.indexCount, 1, 0, 0, 0);
      }
      return list.length;
    };

    this.lastOpaqueDraws = drawList(opaque, this.opaquePipeline!);
    this.lastTranslucentDraws = drawList(translucent, this.translucentPipeline!);
    this.lastXrayDraws = drawList(xray, this.xrayPipeline!);

    pass.end();
  }

  destroy(gpu: GpuDevice): void {
    for (const id of Array.from(this.meshes.keys())) {
      this.removeMesh(gpu, id);
    }
    if (this.sceneUniformBuffer !== null) gpu.destroyBuffer(this.sceneUniformBuffer);
    if (this.fallbackAoUniformBuffer !== null) gpu.destroyBuffer(this.fallbackAoUniformBuffer);
    if (this.fallbackAoTexture !== null) gpu.destroyTexture(this.fallbackAoTexture);
    if (this.fallbackAoSampler !== null) gpu.destroySampler(this.fallbackAoSampler);
  }
}

// ---------------------------------------------------------------------------
// SkinnedMeshPass (Instanced Skinning + Morph Targets + Toon Outline)
// ---------------------------------------------------------------------------

export type VisibilityPassKind = 'main' | 'mirror' | 'shadow';

/** Interleaved skinned vertex: pos(3) + normal(3) + uv(2) + joints(u32x4) + weights(f32x4) = 16 * 4 = 64 bytes. */
const SKINNED_VERTEX_BYTES = 64;
/** `SkinnedInstanceRecord`: worldMatrix(16 f32) + outlineColor(4 f32) + meta(4 u32) = 24 * 4 = 96 bytes. */
const SKINNED_INSTANCE_RECORD_BYTES = 96;

/** One mesh part. Four joints and four weights per vertex, and three numbers per vertex in each morph target. */
export interface SkinnedMeshPrimitive {
  readonly vertexCount: number;
  readonly positions: Float32Array;
  readonly normals: Float32Array;
  readonly uvs: Float32Array;
  readonly joints: Uint32Array;
  readonly weights: Float32Array;
  readonly indices: Uint32Array;
  readonly morphTargetDeltas: readonly Float32Array[];
}

/** What `SkinnedMeshPass` draws of a model: its first mesh, moved by its first skin. */
export interface SkinnedMeshModel {
  readonly meshes: readonly { readonly primitives: readonly SkinnedMeshPrimitive[] }[];
  readonly skins: readonly { readonly joints: readonly number[] }[];
}

export interface SkinnedInstanceHandle {
  readonly modelKey: string;
  readonly instanceId: number;
  readonly batchSlot: number;
}

interface SkinnedInstanceEntry {
  readonly instanceId: number;
  readonly batchSlot: number;
  readonly worldMatrix: Float32Array;
  outlineEnabled: boolean;
  outlineWidth: number;
  outlineColor: [number, number, number, number];
}

interface UploadedSkinnedPrimitive {
  readonly vertexCount: number;
  readonly indexCount: number;
  readonly morphTargetCount: number;
  readonly vertexBuffer: GpuBufferHandle;
  readonly indexBuffer: GpuBufferHandle;
  readonly morphDeltasBuffer: GpuBufferHandle;
}

interface SkinnedModelBatch {
  readonly modelKey: string;
  readonly boneCount: number;
  readonly morphCount: number;
  readonly primitives: readonly SkinnedMeshPrimitive[];
  uploadedPrimitives: UploadedSkinnedPrimitive[];

  capacity: number;
  boneMatricesCpu: Float32Array;
  morphWeightsCpu: Float32Array;
  boneStorageBuffer: GpuBufferHandle | null;
  morphWeightsStorageBuffer: GpuBufferHandle | null;
  visibleInstanceBuffer: GpuBufferHandle | null;
  visibleInstanceCpu: ArrayBuffer;

  readonly instances: Map<number, SkinnedInstanceEntry>;
  readonly freeSlots: number[];
  readonly visibilityByPass: Record<VisibilityPassKind, number[] | null>;
  dirtyBones: boolean;
  dirtyMorphs: boolean;
}

const f32BitsScratch = new Float32Array(1);
const u32BitsScratch = new Uint32Array(f32BitsScratch.buffer);

function float32ToBits(v: number): number {
  f32BitsScratch[0] = v;
  return u32BitsScratch[0]!;
}

function packSkinnedVertices(prim: SkinnedMeshPrimitive): ArrayBuffer {
  const buf = new ArrayBuffer(prim.vertexCount * SKINNED_VERTEX_BYTES);
  const f32 = new Float32Array(buf);
  const u32 = new Uint32Array(buf);
  for (let v = 0; v < prim.vertexCount; v++) {
    const o = v * 16;
    f32[o + 0] = prim.positions[v * 3 + 0]!;
    f32[o + 1] = prim.positions[v * 3 + 1]!;
    f32[o + 2] = prim.positions[v * 3 + 2]!;
    f32[o + 3] = prim.normals[v * 3 + 0]!;
    f32[o + 4] = prim.normals[v * 3 + 1]!;
    f32[o + 5] = prim.normals[v * 3 + 2]!;
    f32[o + 6] = prim.uvs[v * 2 + 0]!;
    f32[o + 7] = prim.uvs[v * 2 + 1]!;
    u32[o + 8] = prim.joints[v * 4 + 0]!;
    u32[o + 9] = prim.joints[v * 4 + 1]!;
    u32[o + 10] = prim.joints[v * 4 + 2]!;
    u32[o + 11] = prim.joints[v * 4 + 3]!;
    f32[o + 12] = prim.weights[v * 4 + 0]!;
    f32[o + 13] = prim.weights[v * 4 + 1]!;
    f32[o + 14] = prim.weights[v * 4 + 2]!;
    f32[o + 15] = prim.weights[v * 4 + 3]!;
  }
  return buf;
}

function packMorphDeltas(prim: SkinnedMeshPrimitive): Float32Array {
  const morphCount = prim.morphTargetDeltas.length;
  if (morphCount === 0) return new Float32Array(4); // non-zero placeholder storage buffer
  const out = new Float32Array(morphCount * prim.vertexCount * 4);
  for (let m = 0; m < morphCount; m++) {
    const delta = prim.morphTargetDeltas[m]!;
    const base = m * prim.vertexCount * 4;
    for (let v = 0; v < prim.vertexCount; v++) {
      out[base + v * 4 + 0] = delta[v * 3 + 0]!;
      out[base + v * 4 + 1] = delta[v * 3 + 1]!;
      out[base + v * 4 + 2] = delta[v * 3 + 2]!;
      out[base + v * 4 + 3] = 0;
    }
  }
  return out;
}

/**
 * Instanced Skinning + Morph Targets + Toon Outline pass.
 * Draws all visible instances of each VRM/skinned model in 1 instanced draw call per primitive
 * via `@builtin(instance_index)` -> `batchSlot`, plus 1 instanced draw call for toon outlines.
 */
export class SkinnedMeshPass implements RenderPass {
  readonly name: string;
  enabled = true;
  order: number;

  readonly camera: Camera3D;
  activePassKind: VisibilityPassKind = 'main';
  sunDirection: [number, number, number] = [0.4, 0.85, 0.35];

  private readonly batches = new Map<string, SkinnedModelBatch>();
  private nextInstanceId = 1;

  private shader: GpuShaderHandle | null = null;
  private mainPipeline: GpuPipelineHandle | null = null;
  private outlinePipeline: GpuPipelineHandle | null = null;
  /** The main and the outline pipeline draw with the same bind groups. */
  private bindGroupLayout: GpuBindGroupLayoutHandle | null = null;
  private cameraUniformBuffer: GpuBufferHandle | null = null;
  private readonly cameraUniformBytes = new ArrayBuffer(96); // mat4 (64) + vec4 (16) + vec4<u32> (16)
  private readonly cameraUniformF32 = new Float32Array(this.cameraUniformBytes);
  private readonly cameraUniformU32 = new Uint32Array(this.cameraUniformBytes);

  lastDrawCalls = 0;
  lastOutlineDrawCalls = 0;
  lastRenderedInstances = 0;

  constructor(camera = new Camera3D(), name = 'skinned-mesh', order = 30) {
    this.name = name;
    this.order = order;
    this.camera = camera;
  }

  /** Registers a model for instanced skinned rendering. */
  registerModel(modelKey: string, model: SkinnedMeshModel, initialCapacity = 8): void {
    const mesh = model.meshes[0];
    if (!mesh || mesh.primitives.length === 0) {
      throw new Error(`Model "${modelKey}" contains no drawable primitives`);
    }
    const boneCount = Math.max(1, model.skins[0]?.joints.length ?? 1);
    const morphCount = mesh.primitives[0]!.morphTargetDeltas.length;
    const cap = Math.max(1, initialCapacity);

    const boneMatricesCpu = new Float32Array(cap * boneCount * 16);
    for (let s = 0; s < cap; s++) {
      for (let b = 0; b < boneCount; b++) {
        mat4Identity(boneMatricesCpu, (s * boneCount + b) * 16);
      }
    }

    this.batches.set(modelKey, {
      modelKey,
      boneCount,
      morphCount,
      primitives: mesh.primitives,
      uploadedPrimitives: [],
      capacity: cap,
      boneMatricesCpu,
      morphWeightsCpu: new Float32Array(cap * Math.max(1, morphCount)),
      boneStorageBuffer: null,
      morphWeightsStorageBuffer: null,
      visibleInstanceBuffer: null,
      visibleInstanceCpu: new ArrayBuffer(cap * SKINNED_INSTANCE_RECORD_BYTES),
      instances: new Map(),
      freeSlots: [],
      visibilityByPass: { main: null, mirror: null, shadow: null },
      dirtyBones: true,
      dirtyMorphs: true,
    });
  }

  private growBatch(batch: SkinnedModelBatch, minCapacity: number, gpu: GpuDevice | null): void {
    if (minCapacity <= batch.capacity) return;
    let nextCap = batch.capacity;
    while (nextCap < minCapacity) nextCap *= 2;

    const nextBones = new Float32Array(nextCap * batch.boneCount * 16);
    nextBones.set(batch.boneMatricesCpu, 0);
    for (let s = batch.capacity; s < nextCap; s++) {
      for (let b = 0; b < batch.boneCount; b++) {
        mat4Identity(nextBones, (s * batch.boneCount + b) * 16);
      }
    }
    batch.boneMatricesCpu = nextBones;

    const morphStride = Math.max(1, batch.morphCount);
    const nextMorphs = new Float32Array(nextCap * morphStride);
    nextMorphs.set(batch.morphWeightsCpu, 0);
    batch.morphWeightsCpu = nextMorphs;
    batch.visibleInstanceCpu = new ArrayBuffer(nextCap * SKINNED_INSTANCE_RECORD_BYTES);
    batch.capacity = nextCap;
    batch.dirtyBones = true;
    batch.dirtyMorphs = true;

    if (gpu !== null) {
      if (batch.boneStorageBuffer !== null) gpu.destroyBuffer(batch.boneStorageBuffer);
      if (batch.morphWeightsStorageBuffer !== null) gpu.destroyBuffer(batch.morphWeightsStorageBuffer);
      if (batch.visibleInstanceBuffer !== null) gpu.destroyBuffer(batch.visibleInstanceBuffer);
      batch.boneStorageBuffer = null;
      batch.morphWeightsStorageBuffer = null;
      batch.visibleInstanceBuffer = null;
    }
  }

  addInstance(modelKey: string, worldMatrix?: Mat4): SkinnedInstanceHandle {
    const batch = this.batches.get(modelKey);
    if (!batch) throw new Error(`Unknown skinned model "${modelKey}"`);
    const slot = batch.freeSlots.pop() ?? batch.instances.size;
    if (slot >= batch.capacity) {
      this.growBatch(batch, slot + 1, null);
    }
    const instanceId = this.nextInstanceId++;
    const mat = mat4();
    if (worldMatrix) mat.set(worldMatrix);
    batch.instances.set(instanceId, {
      instanceId,
      batchSlot: slot,
      worldMatrix: mat,
      outlineEnabled: false,
      outlineWidth: 0.015,
      outlineColor: [0, 0, 0, 1],
    });
    batch.dirtyBones = true;
    batch.dirtyMorphs = true;
    return { modelKey, instanceId, batchSlot: slot };
  }

  removeInstance(handle: SkinnedInstanceHandle): boolean {
    const batch = this.batches.get(handle.modelKey);
    if (!batch) return false;
    const inst = batch.instances.get(handle.instanceId);
    if (!inst) return false;
    batch.instances.delete(handle.instanceId);
    batch.freeSlots.push(inst.batchSlot);
    return true;
  }

  setInstanceTransform(handle: SkinnedInstanceHandle, worldMatrix: Mat4): void {
    const inst = this.batches.get(handle.modelKey)?.instances.get(handle.instanceId);
    if (inst) inst.worldMatrix.set(worldMatrix);
  }

  /** Copies `boneCount * 16` floats for this instance into the contiguous GPU bone storage array. */
  setInstanceBones(handle: SkinnedInstanceHandle, boneMatrices: Float32Array): void {
    const batch = this.batches.get(handle.modelKey);
    const inst = batch?.instances.get(handle.instanceId);
    if (!batch || !inst) return;
    const expected = batch.boneCount * 16;
    const count = Math.min(expected, boneMatrices.length);
    batch.boneMatricesCpu.set(boneMatrices.subarray(0, count), inst.batchSlot * expected);
    batch.dirtyBones = true;
  }

  /** Copies morph target weights for this instance into the contiguous GPU morph storage array. */
  setInstanceMorphWeights(handle: SkinnedInstanceHandle, weights: ArrayLike<number>): void {
    const batch = this.batches.get(handle.modelKey);
    const inst = batch?.instances.get(handle.instanceId);
    if (!batch || !inst || batch.morphCount === 0) return;
    const base = inst.batchSlot * batch.morphCount;
    const count = Math.min(batch.morphCount, weights.length);
    for (let i = 0; i < count; i++) {
      batch.morphWeightsCpu[base + i] = weights[i]!;
    }
    batch.dirtyMorphs = true;
  }

  setInstanceOutline(
    handle: SkinnedInstanceHandle,
    enabled: boolean,
    color: [number, number, number, number] = [0.05, 0.05, 0.08, 1],
    width = 0.015,
  ): void {
    const inst = this.batches.get(handle.modelKey)?.instances.get(handle.instanceId);
    if (!inst) return;
    inst.outlineEnabled = enabled;
    inst.outlineColor = [...color];
    inst.outlineWidth = width;
  }

  /**
   * Sets explicit visible instance IDs for a given render pass (`'main' | 'mirror' | 'shadow'`).
   * Passing `null` draws all active instances in that pass.
   */
  setVisibleInstances(
    modelKey: string,
    passKind: VisibilityPassKind,
    instanceIds: readonly number[] | null,
  ): void {
    const batch = this.batches.get(modelKey);
    if (!batch) return;
    batch.visibilityByPass[passKind] = instanceIds ? Array.from(instanceIds) : null;
  }

  /** Exposes packed bone matrix buffer for inspection/tests. */
  getBatchBoneStorage(modelKey: string): Float32Array | undefined {
    return this.batches.get(modelKey)?.boneMatricesCpu;
  }

  /** Exposes packed morph weight buffer for inspection/tests. */
  getBatchMorphStorage(modelKey: string): Float32Array | undefined {
    return this.batches.get(modelKey)?.morphWeightsCpu;
  }

  setup(gpu: GpuDevice): void {
    this.shader = gpu.createShaderModule({ label: `${this.name}:shader`, code: SKINNED_MESH_WGSL });
    this.cameraUniformBuffer = gpu.createBuffer({
      label: `${this.name}:cam-uniforms`,
      size: this.cameraUniformBytes.byteLength,
      usage: GpuBufferUsage.UNIFORM | GpuBufferUsage.COPY_DST,
    });

    const vertexBuffers = [
      {
        arrayStride: SKINNED_VERTEX_BYTES,
        stepMode: 'vertex' as const,
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' as const },
          { shaderLocation: 1, offset: 12, format: 'float32x3' as const },
          { shaderLocation: 2, offset: 24, format: 'float32x2' as const },
          { shaderLocation: 3, offset: 32, format: 'uint32x4' as const },
          { shaderLocation: 4, offset: 48, format: 'float32x4' as const },
        ],
      },
    ];

    this.bindGroupLayout = gpu.createBindGroupLayout({
      label: `${this.name}:layout`,
      entries: [
        { binding: 0, visibility: GpuShaderStage.VERTEX | GpuShaderStage.FRAGMENT, type: 'uniform' },
        { binding: 1, visibility: GpuShaderStage.VERTEX, type: 'read-only-storage' },
        { binding: 2, visibility: GpuShaderStage.VERTEX, type: 'read-only-storage' },
        { binding: 3, visibility: GpuShaderStage.VERTEX, type: 'read-only-storage' },
        { binding: 4, visibility: GpuShaderStage.VERTEX, type: 'read-only-storage' },
      ],
    });

    this.mainPipeline = gpu.createRenderPipeline({
      label: `${this.name}:main`,
      bindGroupLayouts: [this.bindGroupLayout],
      shader: this.shader,
      vertexEntryPoint: 'vs_main',
      fragmentEntryPoint: 'fs_main',
      colorFormat: gpu.preferredFormat,
      depthFormat: 'depth24plus',
      depthWriteEnabled: true,
      depthCompare: 'less',
      cullMode: 'back',
      vertexBuffers,
    });

    this.outlinePipeline = gpu.createRenderPipeline({
      label: `${this.name}:outline`,
      bindGroupLayouts: [this.bindGroupLayout],
      shader: this.shader,
      vertexEntryPoint: 'vs_outline',
      fragmentEntryPoint: 'fs_outline',
      colorFormat: gpu.preferredFormat,
      depthFormat: 'depth24plus',
      depthWriteEnabled: true,
      depthCompare: 'less',
      cullMode: 'front',
      vertexBuffers,
    });
  }

  private ensureBatchGpuResources(gpu: GpuDevice, batch: SkinnedModelBatch): void {
    if (batch.uploadedPrimitives.length === 0) {
      batch.uploadedPrimitives = batch.primitives.map((prim, idx) => {
        const vbBytes = packSkinnedVertices(prim);
        const vertexBuffer = gpu.createBuffer({
          label: `${this.name}:${batch.modelKey}:vb:${idx}`,
          size: vbBytes.byteLength,
          usage: GpuBufferUsage.VERTEX | GpuBufferUsage.COPY_DST,
        });
        gpu.writeBuffer(vertexBuffer, vbBytes);

        const indexBuffer = gpu.createBuffer({
          label: `${this.name}:${batch.modelKey}:ib:${idx}`,
          size: prim.indices.byteLength,
          usage: GpuBufferUsage.INDEX | GpuBufferUsage.COPY_DST,
        });
        gpu.writeBuffer(indexBuffer, prim.indices);

        const morphDeltas = packMorphDeltas(prim);
        const morphDeltasBuffer = gpu.createBuffer({
          label: `${this.name}:${batch.modelKey}:morphDeltas:${idx}`,
          size: morphDeltas.byteLength,
          usage: GpuBufferUsage.STORAGE | GpuBufferUsage.COPY_DST,
        });
        gpu.writeBuffer(morphDeltasBuffer, morphDeltas);

        return {
          vertexCount: prim.vertexCount,
          indexCount: prim.indices.length,
          morphTargetCount: prim.morphTargetDeltas.length,
          vertexBuffer,
          indexBuffer,
          morphDeltasBuffer,
        };
      });
    }

    if (batch.boneStorageBuffer === null) {
      batch.boneStorageBuffer = gpu.createBuffer({
        label: `${this.name}:${batch.modelKey}:bones`,
        size: batch.boneMatricesCpu.byteLength,
        usage: GpuBufferUsage.STORAGE | GpuBufferUsage.COPY_DST,
      });
      batch.dirtyBones = true;
    }
    if (batch.morphWeightsStorageBuffer === null) {
      batch.morphWeightsStorageBuffer = gpu.createBuffer({
        label: `${this.name}:${batch.modelKey}:morphWeights`,
        size: batch.morphWeightsCpu.byteLength,
        usage: GpuBufferUsage.STORAGE | GpuBufferUsage.COPY_DST,
      });
      batch.dirtyMorphs = true;
    }
    if (batch.visibleInstanceBuffer === null) {
      batch.visibleInstanceBuffer = gpu.createBuffer({
        label: `${this.name}:${batch.modelKey}:visibleInstances`,
        size: batch.visibleInstanceCpu.byteLength,
        usage: GpuBufferUsage.STORAGE | GpuBufferUsage.COPY_DST,
      });
    }
  }

  execute(ctx: RenderPassContext): void {
    const { gpu, encoder, width, height } = ctx;
    this.lastDrawCalls = 0;
    this.lastOutlineDrawCalls = 0;
    this.lastRenderedInstances = 0;
    if (this.batches.size === 0) return;

    const viewProj = this.camera.updateMatrices(width / Math.max(1, height));
    const loadOp = ctx.clearedTargets.has(ctx.targetTexture) ? 'load' : 'clear';
    ctx.clearedTargets.add(ctx.targetTexture);

    const pass = encoder.beginRenderPass({
      label: `${this.name}:${this.activePassKind}`,
      colorAttachments: [
        {
          texture: ctx.targetTexture,
          loadOp,
          storeOp: 'store',
          clearValue: { r: 0.1, g: 0.12, b: 0.16, a: 1 },
        },
      ],
      depthStencilAttachment: ctx.depthTexture
        ? {
            texture: ctx.depthTexture,
            depthLoadOp: loadOp,
            depthStoreOp: 'store',
            depthClearValue: 1.0,
          }
        : undefined,
    });

    for (const batch of this.batches.values()) {
      const explicitIds = batch.visibilityByPass[this.activePassKind];
      const visible: SkinnedInstanceEntry[] = [];
      if (explicitIds !== null) {
        for (let i = 0; i < explicitIds.length; i++) {
          const inst = batch.instances.get(explicitIds[i]!);
          if (inst) visible.push(inst);
        }
      } else {
        for (const inst of batch.instances.values()) {
          visible.push(inst);
        }
      }

      if (visible.length === 0) continue;
      this.ensureBatchGpuResources(gpu, batch);

      if (batch.dirtyBones) {
        gpu.writeBuffer(batch.boneStorageBuffer!, batch.boneMatricesCpu);
        batch.dirtyBones = false;
      }
      if (batch.dirtyMorphs) {
        gpu.writeBuffer(batch.morphWeightsStorageBuffer!, batch.morphWeightsCpu);
        batch.dirtyMorphs = false;
      }

      // Pack visible instances (ordered so outlined instances are contiguous at the front!)
      const outlined: SkinnedInstanceEntry[] = [];
      const plain: SkinnedInstanceEntry[] = [];
      for (let i = 0; i < visible.length; i++) {
        const inst = visible[i]!;
        if (inst.outlineEnabled && this.activePassKind !== 'shadow') outlined.push(inst);
        else plain.push(inst);
      }
      const ordered = [...outlined, ...plain];
      const f32 = new Float32Array(batch.visibleInstanceCpu);
      const u32 = new Uint32Array(batch.visibleInstanceCpu);

      for (let i = 0; i < ordered.length; i++) {
        const inst = ordered[i]!;
        const o = i * 24;
        f32.set(inst.worldMatrix, o);
        f32[o + 16] = inst.outlineColor[0];
        f32[o + 17] = inst.outlineColor[1];
        f32[o + 18] = inst.outlineColor[2];
        f32[o + 19] = inst.outlineColor[3];
        u32[o + 20] = inst.batchSlot >>> 0;
        u32[o + 21] = float32ToBits(inst.outlineWidth);
        u32[o + 22] = inst.outlineEnabled ? 1 : 0;
        u32[o + 23] = 0;
      }
      gpu.writeBuffer(
        batch.visibleInstanceBuffer!,
        new Uint8Array(batch.visibleInstanceCpu, 0, ordered.length * SKINNED_INSTANCE_RECORD_BYTES),
      );
      this.lastRenderedInstances += ordered.length;

      for (let p = 0; p < batch.uploadedPrimitives.length; p++) {
        const prim = batch.uploadedPrimitives[p]!;
        this.cameraUniformF32.set(viewProj, 0);
        this.cameraUniformF32[16] = this.sunDirection[0];
        this.cameraUniformF32[17] = this.sunDirection[1];
        this.cameraUniformF32[18] = this.sunDirection[2];
        this.cameraUniformF32[19] = 0.25;
        this.cameraUniformU32[20] = batch.boneCount >>> 0;
        this.cameraUniformU32[21] = prim.morphTargetCount >>> 0;
        this.cameraUniformU32[22] = prim.vertexCount >>> 0;
        this.cameraUniformU32[23] = outlined.length > 0 ? 1 : 0;
        gpu.writeBuffer(this.cameraUniformBuffer!, this.cameraUniformBytes);

        const bg = gpu.createBindGroup({
          label: `${this.name}:${batch.modelKey}:bg:${p}`,
          layout: this.bindGroupLayout!,
          entries: [
            { binding: 0, resource: { type: 'buffer', buffer: this.cameraUniformBuffer! } },
            { binding: 1, resource: { type: 'buffer', buffer: batch.visibleInstanceBuffer! } },
            { binding: 2, resource: { type: 'buffer', buffer: batch.boneStorageBuffer! } },
            { binding: 3, resource: { type: 'buffer', buffer: batch.morphWeightsStorageBuffer! } },
            { binding: 4, resource: { type: 'buffer', buffer: prim.morphDeltasBuffer } },
          ],
        });
        ctx.afterSubmit(() => gpu.destroyBindGroup(bg));

        pass.setPipeline(this.mainPipeline!);
        pass.setBindGroup(0, bg);
        pass.setVertexBuffer(0, prim.vertexBuffer);
        pass.setIndexBuffer(prim.indexBuffer, 'uint32');
        pass.drawIndexed(prim.indexCount, ordered.length, 0, 0, 0);
        this.lastDrawCalls += 1;

        // 1 instanced draw call for toon outlines of outlined instances (first `outlined.length` slots)
        if (outlined.length > 0) {
          pass.setPipeline(this.outlinePipeline!);
          pass.setBindGroup(0, bg);
          pass.drawIndexed(prim.indexCount, outlined.length, 0, 0, 0);
          this.lastOutlineDrawCalls += 1;
        }
      }
    }

    pass.end();
  }

  destroy(gpu: GpuDevice): void {
    for (const batch of this.batches.values()) {
      for (const prim of batch.uploadedPrimitives) {
        gpu.destroyBuffer(prim.vertexBuffer);
        gpu.destroyBuffer(prim.indexBuffer);
        gpu.destroyBuffer(prim.morphDeltasBuffer);
      }
      if (batch.boneStorageBuffer !== null) gpu.destroyBuffer(batch.boneStorageBuffer);
      if (batch.morphWeightsStorageBuffer !== null) gpu.destroyBuffer(batch.morphWeightsStorageBuffer);
      if (batch.visibleInstanceBuffer !== null) gpu.destroyBuffer(batch.visibleInstanceBuffer);
    }
    this.batches.clear();
    if (this.cameraUniformBuffer !== null) gpu.destroyBuffer(this.cameraUniformBuffer);
  }
}

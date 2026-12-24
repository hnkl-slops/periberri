/**
 * Pure-TS 3D Geometry representation, mesh processing utilities, and parametric
 * right-handed (outward CCW) geometry builders for PeriBerri Engine.
 */

import { clamp } from '@periberri/core';

export type Vec2Tuple = readonly [number, number];
export type Vec3Tuple = readonly [number, number, number];

export interface BoundingSphere3D {
  readonly center: [number, number, number];
  readonly radius: number;
}

export interface Geometry3DInit {
  positions: Float32Array;
  normals?: Float32Array;
  uvs?: Float32Array;
  aoUvs?: Float32Array;
  colors?: Float32Array;
  indices?: Uint32Array;
}

/**
 * Retained 3D mesh geometry buffer container supporting both indexed and non-indexed
 * triangle lists, dynamic in-place vertex updates (`markPositionsDirty()`), metric UVs,
 * Hybrid AO atlas UVs (`aoUvs`), and optional RGB/RGBA vertex colors.
 */
export class Geometry3D {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  aoUvs?: Float32Array;
  colors?: Float32Array;
  indices?: Uint32Array;
  drawStart = 0;
  drawCount?: number;
  version = 1;
  private cachedSphere: BoundingSphere3D | null = null;

  constructor(init?: Geometry3DInit) {
    const positions = init?.positions ?? new Float32Array(0);
    const vCount = Math.floor(positions.length / 3);
    this.positions = positions;
    this.normals = init?.normals ?? new Float32Array(vCount * 3);
    this.uvs = init?.uvs ?? new Float32Array(vCount * 2);
    if (init?.aoUvs) this.aoUvs = init.aoUvs;
    if (init?.colors) this.colors = init.colors;
    if (init?.indices) this.indices = init.indices;
    if (!init?.normals && vCount > 0) {
      this.computeVertexNormals();
    }
  }

  get vertexCount(): number {
    return Math.floor(this.positions.length / 3);
  }

  get colorComponents(): 3 | 4 {
    if (!this.colors || this.vertexCount === 0) return 3;
    return Math.round(this.colors.length / this.vertexCount) === 4 ? 4 : 3;
  }

  /** Signals GPU backends to re-upload mutated position/attribute data on next draw. */
  markPositionsDirty(): void {
    this.version++;
    this.cachedSphere = null;
  }

  /** Signals GPU backends to re-upload mutated UV/color/normal attributes on next draw. */
  markAttributesDirty(): void {
    this.version++;
  }

  setDrawRange(start: number, count?: number): this {
    this.drawStart = Math.max(0, start | 0);
    this.drawCount = count === undefined ? undefined : Math.max(0, count | 0);
    return this;
  }

  clone(): Geometry3D {
    return new Geometry3D({
      positions: this.positions.slice(),
      normals: this.normals.slice(),
      uvs: this.uvs.slice(),
      aoUvs: this.aoUvs?.slice(),
      colors: this.colors?.slice(),
      indices: this.indices?.slice(),
    });
  }

  translate(x: number, y: number, z: number): this {
    const pos = this.positions;
    for (let i = 0; i < pos.length; i += 3) {
      pos[i] = pos[i]! + x;
      pos[i + 1] = pos[i + 1]! + y;
      pos[i + 2] = pos[i + 2]! + z;
    }
    this.markPositionsDirty();
    return this;
  }

  scale(x: number, y: number, z: number): this {
    const pos = this.positions;
    const nrm = this.normals;
    const invX = x !== 0 ? 1 / x : 0;
    const invY = y !== 0 ? 1 / y : 0;
    const invZ = z !== 0 ? 1 / z : 0;
    for (let i = 0; i < pos.length; i += 3) {
      pos[i] = pos[i]! * x;
      pos[i + 1] = pos[i + 1]! * y;
      pos[i + 2] = pos[i + 2]! * z;
      const nx = nrm[i]! * invX;
      const ny = nrm[i + 1]! * invY;
      const nz = nrm[i + 2]! * invZ;
      const len = Math.hypot(nx, ny, nz);
      if (len > 1e-12) {
        nrm[i] = nx / len;
        nrm[i + 1] = ny / len;
        nrm[i + 2] = nz / len;
      }
    }
    if (x * y * z < 0) {
      this.flipWinding();
    }
    this.markPositionsDirty();
    return this;
  }

  rotateX(rad: number): this {
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const pos = this.positions;
    const nrm = this.normals;
    for (let i = 0; i < pos.length; i += 3) {
      const py = pos[i + 1]!;
      const pz = pos[i + 2]!;
      pos[i + 1] = py * c - pz * s;
      pos[i + 2] = py * s + pz * c;
      const ny = nrm[i + 1]!;
      const nz = nrm[i + 2]!;
      nrm[i + 1] = ny * c - nz * s;
      nrm[i + 2] = ny * s + nz * c;
    }
    this.markPositionsDirty();
    return this;
  }

  rotateY(rad: number): this {
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const pos = this.positions;
    const nrm = this.normals;
    for (let i = 0; i < pos.length; i += 3) {
      const px = pos[i]!;
      const pz = pos[i + 2]!;
      pos[i] = px * c + pz * s;
      pos[i + 2] = -px * s + pz * c;
      const nx = nrm[i]!;
      const nz = nrm[i + 2]!;
      nrm[i] = nx * c + nz * s;
      nrm[i + 2] = -nx * s + nz * c;
    }
    this.markPositionsDirty();
    return this;
  }

  rotateZ(rad: number): this {
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    const pos = this.positions;
    const nrm = this.normals;
    for (let i = 0; i < pos.length; i += 3) {
      const px = pos[i]!;
      const py = pos[i + 1]!;
      pos[i] = px * c - py * s;
      pos[i + 1] = px * s + py * c;
      const nx = nrm[i]!;
      const ny = nrm[i + 1]!;
      nrm[i] = nx * c - ny * s;
      nrm[i + 1] = nx * s + ny * c;
    }
    this.markPositionsDirty();
    return this;
  }

  /** Applies a column-major 4x4 matrix to positions and inverse-transpose 3x3 to normals. */
  applyMatrix4(m: ArrayLike<number>): this {
    const m00 = m[0]!;
    const m10 = m[1]!;
    const m20 = m[2]!;
    const m01 = m[4]!;
    const m11 = m[5]!;
    const m21 = m[6]!;
    const m02 = m[8]!;
    const m12 = m[9]!;
    const m22 = m[10]!;
    const tx = m[12]!;
    const ty = m[13]!;
    const tz = m[14]!;

    // Cofactor matrix (= det * inverse-transpose of upper-left 3x3)
    const c00 = m11 * m22 - m21 * m12;
    const c01 = m21 * m02 - m01 * m22;
    const c02 = m01 * m12 - m11 * m02;
    const c10 = m20 * m12 - m10 * m22;
    const c11 = m00 * m22 - m20 * m02;
    const c12 = m10 * m02 - m00 * m12;
    const c20 = m10 * m21 - m20 * m11;
    const c21 = m20 * m01 - m00 * m21;
    const c22 = m00 * m11 - m10 * m01;
    const det = m00 * c00 + m01 * c10 + m02 * c20;
    const sign = det < 0 ? -1 : 1;

    const pos = this.positions;
    const nrm = this.normals;
    for (let i = 0; i < pos.length; i += 3) {
      const px = pos[i]!;
      const py = pos[i + 1]!;
      const pz = pos[i + 2]!;
      pos[i] = m00 * px + m01 * py + m02 * pz + tx;
      pos[i + 1] = m10 * px + m11 * py + m12 * pz + ty;
      pos[i + 2] = m20 * px + m21 * py + m22 * pz + tz;

      const nx = nrm[i]!;
      const ny = nrm[i + 1]!;
      const nz = nrm[i + 2]!;
      const tnx = sign * (c00 * nx + c10 * ny + c20 * nz);
      const tny = sign * (c01 * nx + c11 * ny + c21 * nz);
      const tnz = sign * (c02 * nx + c12 * ny + c22 * nz);
      const len = Math.hypot(tnx, tny, tnz);
      if (len > 1e-12) {
        nrm[i] = tnx / len;
        nrm[i + 1] = tny / len;
        nrm[i + 2] = tnz / len;
      }
    }
    if (det < 0) {
      this.flipWinding();
    }
    this.markPositionsDirty();
    return this;
  }

  private flipWinding(): void {
    if (this.indices) {
      const idx = this.indices;
      for (let i = 0; i + 2 < idx.length; i += 3) {
        const tmp = idx[i + 1]!;
        idx[i + 1] = idx[i + 2]!;
        idx[i + 2] = tmp;
      }
    } else {
      const vStrideColor = this.colorComponents;
      for (let v = 0; v + 2 < this.vertexCount; v += 3) {
        swapSlice(this.positions, (v + 1) * 3, (v + 2) * 3, 3);
        swapSlice(this.normals, (v + 1) * 3, (v + 2) * 3, 3);
        swapSlice(this.uvs, (v + 1) * 2, (v + 2) * 2, 2);
        if (this.aoUvs) swapSlice(this.aoUvs, (v + 1) * 2, (v + 2) * 2, 2);
        if (this.colors) swapSlice(this.colors, (v + 1) * vStrideColor, (v + 2) * vStrideColor, vStrideColor);
      }
    }
  }

  toNonIndexed(): Geometry3D {
    if (!this.indices) return this.clone();
    const idx = this.indices;
    const outCount = idx.length;
    const positions = new Float32Array(outCount * 3);
    const normals = new Float32Array(outCount * 3);
    const uvs = new Float32Array(outCount * 2);
    const aoUvs = this.aoUvs ? new Float32Array(outCount * 2) : undefined;
    const cComp = this.colorComponents;
    const colors = this.colors ? new Float32Array(outCount * cComp) : undefined;

    for (let i = 0; i < outCount; i++) {
      const v = idx[i]!;
      positions[i * 3] = this.positions[v * 3]!;
      positions[i * 3 + 1] = this.positions[v * 3 + 1]!;
      positions[i * 3 + 2] = this.positions[v * 3 + 2]!;

      normals[i * 3] = this.normals[v * 3]!;
      normals[i * 3 + 1] = this.normals[v * 3 + 1]!;
      normals[i * 3 + 2] = this.normals[v * 3 + 2]!;

      uvs[i * 2] = this.uvs[v * 2] ?? 0;
      uvs[i * 2 + 1] = this.uvs[v * 2 + 1] ?? 0;

      if (aoUvs && this.aoUvs) {
        aoUvs[i * 2] = this.aoUvs[v * 2]!;
        aoUvs[i * 2 + 1] = this.aoUvs[v * 2 + 1]!;
      }
      if (colors && this.colors) {
        for (let c = 0; c < cComp; c++) {
          colors[i * cComp + c] = this.colors[v * cComp + c]!;
        }
      }
    }
    return new Geometry3D({ positions, normals, uvs, aoUvs, colors });
  }

  /** Recomputes area-weighted smooth vertex normals from current triangle positions. */
  computeVertexNormals(): this {
    const vCount = this.vertexCount;
    if (this.normals.length !== vCount * 3) {
      this.normals = new Float32Array(vCount * 3);
    } else {
      this.normals.fill(0);
    }
    const pos = this.positions;
    const nrm = this.normals;

    if (this.indices) {
      const idx = this.indices;
      for (let i = 0; i + 2 < idx.length; i += 3) {
        const a = idx[i]! * 3;
        const b = idx[i + 1]! * 3;
        const c = idx[i + 2]! * 3;
        const abx = pos[b]! - pos[a]!;
        const aby = pos[b + 1]! - pos[a + 1]!;
        const abz = pos[b + 2]! - pos[a + 2]!;
        const acx = pos[c]! - pos[a]!;
        const acy = pos[c + 1]! - pos[a + 1]!;
        const acz = pos[c + 2]! - pos[a + 2]!;
        const nx = aby * acz - abz * acy;
        const ny = abz * acx - abx * acz;
        const nz = abx * acy - aby * acx;
        nrm[a] = nrm[a]! + nx;
        nrm[a + 1] = nrm[a + 1]! + ny;
        nrm[a + 2] = nrm[a + 2]! + nz;
        nrm[b] = nrm[b]! + nx;
        nrm[b + 1] = nrm[b + 1]! + ny;
        nrm[b + 2] = nrm[b + 2]! + nz;
        nrm[c] = nrm[c]! + nx;
        nrm[c + 1] = nrm[c + 1]! + ny;
        nrm[c + 2] = nrm[c + 2]! + nz;
      }
    } else {
      for (let v = 0; v + 2 < vCount; v += 3) {
        const a = v * 3;
        const b = (v + 1) * 3;
        const c = (v + 2) * 3;
        const abx = pos[b]! - pos[a]!;
        const aby = pos[b + 1]! - pos[a + 1]!;
        const abz = pos[b + 2]! - pos[a + 2]!;
        const acx = pos[c]! - pos[a]!;
        const acy = pos[c + 1]! - pos[a + 1]!;
        const acz = pos[c + 2]! - pos[a + 2]!;
        const nx = aby * acz - abz * acy;
        const ny = abz * acx - abx * acz;
        const nz = abx * acy - aby * acx;
        nrm[a] = nx;
        nrm[a + 1] = ny;
        nrm[a + 2] = nz;
        nrm[b] = nx;
        nrm[b + 1] = ny;
        nrm[b + 2] = nz;
        nrm[c] = nx;
        nrm[c + 1] = ny;
        nrm[c + 2] = nz;
      }
    }

    for (let i = 0; i < nrm.length; i += 3) {
      const len = Math.hypot(nrm[i]!, nrm[i + 1]!, nrm[i + 2]!);
      if (len > 1e-12) {
        nrm[i] = nrm[i]! / len;
        nrm[i + 1] = nrm[i + 1]! / len;
        nrm[i + 2] = nrm[i + 2]! / len;
      } else {
        nrm[i + 1] = 1;
      }
    }
    this.markAttributesDirty();
    return this;
  }

  boundingSphere(): BoundingSphere3D {
    if (this.cachedSphere) return this.cachedSphere;
    const pos = this.positions;
    if (pos.length < 3) {
      this.cachedSphere = { center: [0, 0, 0], radius: 0 };
      return this.cachedSphere;
    }
    let minX = Infinity;
    let minY = Infinity;
    let minZ = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let maxZ = -Infinity;
    for (let i = 0; i < pos.length; i += 3) {
      const x = pos[i]!;
      const y = pos[i + 1]!;
      const z = pos[i + 2]!;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (z < minZ) minZ = z;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
      if (z > maxZ) maxZ = z;
    }
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    let maxR2 = 0;
    for (let i = 0; i < pos.length; i += 3) {
      const dx = pos[i]! - cx;
      const dy = pos[i + 1]! - cy;
      const dz = pos[i + 2]! - cz;
      const r2 = dx * dx + dy * dy + dz * dz;
      if (r2 > maxR2) maxR2 = r2;
    }
    this.cachedSphere = { center: [cx, cy, cz], radius: Math.sqrt(maxR2) };
    return this.cachedSphere;
  }
}

function swapSlice(arr: Float32Array, a: number, b: number, count: number): void {
  for (let k = 0; k < count; k++) {
    const tmp = arr[a + k]!;
    arr[a + k] = arr[b + k]!;
    arr[b + k] = tmp;
  }
}

// ---------------------------------------------------------------------------
// Geometry Processing Utilities
// ---------------------------------------------------------------------------

/** Merges multiple `Geometry3D` buffers into a single combined `Geometry3D`. */
export function mergeGeometries3D(geoms: readonly Geometry3D[]): Geometry3D {
  if (geoms.length === 0) return new Geometry3D();

  const allIndexed = geoms.every((g) => g.indices !== undefined);
  const anyIndexed = geoms.some((g) => g.indices !== undefined);
  const normalized: readonly Geometry3D[] =
    anyIndexed && !allIndexed ? geoms.map((g) => (g.indices ? g.toNonIndexed() : g)) : geoms;

  let totalVerts = 0;
  let totalIndices = 0;
  let hasAoUvs = false;
  let hasColors = false;
  let maxColorComp: 3 | 4 = 3;

  for (const g of normalized) {
    totalVerts += g.vertexCount;
    if (g.indices) totalIndices += g.indices.length;
    if (g.aoUvs) hasAoUvs = true;
    if (g.colors) {
      hasColors = true;
      if (g.colorComponents === 4) maxColorComp = 4;
    }
  }

  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);
  const aoUvs = hasAoUvs ? new Float32Array(totalVerts * 2) : undefined;
  const colors = hasColors ? new Float32Array(totalVerts * maxColorComp).fill(1) : undefined;
  const indices = allIndexed ? new Uint32Array(totalIndices) : undefined;

  let vBase = 0;
  let iBase = 0;
  for (const g of normalized) {
    const vc = g.vertexCount;
    positions.set(g.positions.subarray(0, vc * 3), vBase * 3);
    normals.set(g.normals.subarray(0, vc * 3), vBase * 3);
    if (g.uvs.length >= vc * 2) {
      uvs.set(g.uvs.subarray(0, vc * 2), vBase * 2);
    }
    if (aoUvs && g.aoUvs) {
      aoUvs.set(g.aoUvs.subarray(0, vc * 2), vBase * 2);
    }
    if (colors && g.colors) {
      const gComp = g.colorComponents;
      if (gComp === maxColorComp) {
        colors.set(g.colors.subarray(0, vc * maxColorComp), vBase * maxColorComp);
      } else {
        for (let v = 0; v < vc; v++) {
          colors[(vBase + v) * 4] = g.colors[v * 3]!;
          colors[(vBase + v) * 4 + 1] = g.colors[v * 3 + 1]!;
          colors[(vBase + v) * 4 + 2] = g.colors[v * 3 + 2]!;
          colors[(vBase + v) * 4 + 3] = 1;
        }
      }
    }
    if (indices && g.indices) {
      for (let i = 0; i < g.indices.length; i++) {
        indices[iBase + i] = g.indices[i]! + vBase;
      }
      iBase += g.indices.length;
    }
    vBase += vc;
  }

  return new Geometry3D({ positions, normals, uvs, aoUvs, colors, indices });
}

/**
 * Welds coincident vertex positions within `tolerance`, strips degenerate triangles,
 * and computes smooth area-weighted vertex normals across all seams.
 */
export function mergeVertices3D(geom: Geometry3D, tolerance = 1e-5): Geometry3D {
  const vCount = geom.vertexCount;
  if (vCount === 0) return geom.clone();

  const invTol = 1 / Math.max(tolerance, 1e-9);
  const posMap = new Map<string, number>();
  const remap = new Uint32Array(vCount);
  const uniqueSrc: number[] = [];

  for (let v = 0; v < vCount; v++) {
    const qx = Math.round(geom.positions[v * 3]! * invTol);
    const qy = Math.round(geom.positions[v * 3 + 1]! * invTol);
    const qz = Math.round(geom.positions[v * 3 + 2]! * invTol);
    const key = `${qx},${qy},${qz}`;
    let idx = posMap.get(key);
    if (idx === undefined) {
      idx = uniqueSrc.length;
      posMap.set(key, idx);
      uniqueSrc.push(v);
    }
    remap[v] = idx;
  }

  const uCount = uniqueSrc.length;
  const positions = new Float32Array(uCount * 3);
  const uvs = new Float32Array(uCount * 2);
  const aoUvs = geom.aoUvs ? new Float32Array(uCount * 2) : undefined;
  const cComp = geom.colorComponents;
  const colors = geom.colors ? new Float32Array(uCount * cComp) : undefined;

  for (let u = 0; u < uCount; u++) {
    const src = uniqueSrc[u]!;
    positions[u * 3] = geom.positions[src * 3]!;
    positions[u * 3 + 1] = geom.positions[src * 3 + 1]!;
    positions[u * 3 + 2] = geom.positions[src * 3 + 2]!;
    uvs[u * 2] = geom.uvs[src * 2] ?? 0;
    uvs[u * 2 + 1] = geom.uvs[src * 2 + 1] ?? 0;
    if (aoUvs && geom.aoUvs) {
      aoUvs[u * 2] = geom.aoUvs[src * 2]!;
      aoUvs[u * 2 + 1] = geom.aoUvs[src * 2 + 1]!;
    }
    if (colors && geom.colors) {
      for (let c = 0; c < cComp; c++) {
        colors[u * cComp + c] = geom.colors[src * cComp + c]!;
      }
    }
  }

  const outIndices: number[] = [];
  if (geom.indices) {
    const idx = geom.indices;
    for (let i = 0; i + 2 < idx.length; i += 3) {
      const a = remap[idx[i]!]!;
      const b = remap[idx[i + 1]!]!;
      const c = remap[idx[i + 2]!]!;
      if (a !== b && b !== c && a !== c) {
        outIndices.push(a, b, c);
      }
    }
  } else {
    for (let v = 0; v + 2 < vCount; v += 3) {
      const a = remap[v]!;
      const b = remap[v + 1]!;
      const c = remap[v + 2]!;
      if (a !== b && b !== c && a !== c) {
        outIndices.push(a, b, c);
      }
    }
  }

  const merged = new Geometry3D({
    positions,
    uvs,
    aoUvs,
    colors,
    indices: new Uint32Array(outIndices),
  });
  merged.computeVertexNormals();
  return merged;
}

/**
 * Smooths vertex normals across neighboring faces meeting at an angle smaller than
 * `creaseAngleRad` while keeping sharp split normals along crisper edges.
 */
export function toCreasedNormals3D(
  geom: Geometry3D,
  creaseAngleRad = (40 * Math.PI) / 180,
): Geometry3D {
  const nonIndexed = geom.indices ? geom.toNonIndexed() : geom.clone();
  const vCount = nonIndexed.vertexCount;
  const triCount = Math.floor(vCount / 3);
  if (triCount === 0) return nonIndexed;

  const cosThreshold = Math.cos(creaseAngleRad);
  const pos = nonIndexed.positions;
  const faceNormals = new Float32Array(triCount * 3);
  const unitNormals = new Float32Array(triCount * 3);

  for (let t = 0; t < triCount; t++) {
    const a = t * 9;
    const b = a + 3;
    const c = a + 6;
    const abx = pos[b]! - pos[a]!;
    const aby = pos[b + 1]! - pos[a + 1]!;
    const abz = pos[b + 2]! - pos[a + 2]!;
    const acx = pos[c]! - pos[a]!;
    const acy = pos[c + 1]! - pos[a + 1]!;
    const acz = pos[c + 2]! - pos[a + 2]!;
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    faceNormals[t * 3] = nx;
    faceNormals[t * 3 + 1] = ny;
    faceNormals[t * 3 + 2] = nz;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      unitNormals[t * 3] = nx / len;
      unitNormals[t * 3 + 1] = ny / len;
      unitNormals[t * 3 + 2] = nz / len;
    }
  }

  const invTol = 1e5;
  const buckets = new Map<string, number[]>();
  const keys = new Array<string>(vCount);
  for (let v = 0; v < vCount; v++) {
    const key = `${Math.round(pos[v * 3]! * invTol)},${Math.round(pos[v * 3 + 1]! * invTol)},${Math.round(pos[v * 3 + 2]! * invTol)}`;
    keys[v] = key;
    const list = buckets.get(key);
    if (list) list.push(v);
    else buckets.set(key, [v]);
  }

  const outNormals = nonIndexed.normals;
  for (let v = 0; v < vCount; v++) {
    const t0 = Math.floor(v / 3);
    const ux0 = unitNormals[t0 * 3]!;
    const uy0 = unitNormals[t0 * 3 + 1]!;
    const uz0 = unitNormals[t0 * 3 + 2]!;
    const neighbors = buckets.get(keys[v]!)!;
    let sx = 0;
    let sy = 0;
    let sz = 0;
    for (let k = 0; k < neighbors.length; k++) {
      const t1 = Math.floor(neighbors[k]! / 3);
      const dot =
        ux0 * unitNormals[t1 * 3]! +
        uy0 * unitNormals[t1 * 3 + 1]! +
        uz0 * unitNormals[t1 * 3 + 2]!;
      if (dot > cosThreshold) {
        sx += faceNormals[t1 * 3]!;
        sy += faceNormals[t1 * 3 + 1]!;
        sz += faceNormals[t1 * 3 + 2]!;
      }
    }
    const len = Math.hypot(sx, sy, sz);
    if (len > 1e-12) {
      outNormals[v * 3] = sx / len;
      outNormals[v * 3 + 1] = sy / len;
      outNormals[v * 3 + 2] = sz / len;
    } else {
      outNormals[v * 3] = ux0;
      outNormals[v * 3 + 1] = uy0;
      outNormals[v * 3 + 2] = uz0;
    }
  }
  return nonIndexed;
}

/**
 * Extracts crisp exterior boundary and sharp-crease line segments (`[x0,y0,z0, x1,y1,z1, ...]`)
 * from `geom`, suppressing coplanar quad diagonals whose faces meet below `thresholdAngleDeg`.
 */
export function edgesGeometry3D(geom: Geometry3D, thresholdAngleDeg = 1): Float32Array {
  const vCount = geom.vertexCount;
  if (vCount === 0) return new Float32Array(0);

  const thresholdDot = Math.cos((thresholdAngleDeg * Math.PI) / 180);
  const pos = geom.positions;
  const precision = 1e4;
  const posIdMap = new Map<string, number>();
  const vertPosId = new Uint32Array(vCount);
  let nextPosId = 0;

  for (let v = 0; v < vCount; v++) {
    const key = `${Math.round(pos[v * 3]! * precision)},${Math.round(pos[v * 3 + 1]! * precision)},${Math.round(pos[v * 3 + 2]! * precision)}`;
    let id = posIdMap.get(key);
    if (id === undefined) {
      id = nextPosId++;
      posIdMap.set(key, id);
    }
    vertPosId[v] = id;
  }

  interface PendingEdge {
    readonly v0: number;
    readonly v1: number;
    readonly nx: number;
    readonly ny: number;
    readonly nz: number;
  }

  const edgeMap = new Map<string, PendingEdge | null>();
  const emitted: number[] = [];

  const triCount = geom.indices ? Math.floor(geom.indices.length / 3) : Math.floor(vCount / 3);
  for (let t = 0; t < triCount; t++) {
    const i0 = geom.indices ? geom.indices[t * 3]! : t * 3;
    const i1 = geom.indices ? geom.indices[t * 3 + 1]! : t * 3 + 1;
    const i2 = geom.indices ? geom.indices[t * 3 + 2]! : t * 3 + 2;

    const p0 = vertPosId[i0]!;
    const p1 = vertPosId[i1]!;
    const p2 = vertPosId[i2]!;
    if (p0 === p1 || p1 === p2 || p0 === p2) continue;

    const a = i0 * 3;
    const b = i1 * 3;
    const c = i2 * 3;
    const abx = pos[b]! - pos[a]!;
    const aby = pos[b + 1]! - pos[a + 1]!;
    const abz = pos[b + 2]! - pos[a + 2]!;
    const acx = pos[c]! - pos[a]!;
    const acy = pos[c + 1]! - pos[a + 1]!;
    const acz = pos[c + 2]! - pos[a + 2]!;
    let nx = aby * acz - abz * acy;
    let ny = abz * acx - abx * acz;
    let nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz);
    if (len <= 1e-12) continue;
    nx /= len;
    ny /= len;
    nz /= len;

    const corners: [number, number, number, number][] = [
      [i0, i1, p0, p1],
      [i1, i2, p1, p2],
      [i2, i0, p2, p0],
    ];
    for (let e = 0; e < 3; e++) {
      const [va, vb, pa, pb] = corners[e]!;
      const key = pa < pb ? `${pa}_${pb}` : `${pb}_${pa}`;
      if (!edgeMap.has(key)) {
        edgeMap.set(key, { v0: va, v1: vb, nx, ny, nz });
      } else {
        const prev = edgeMap.get(key);
        if (prev) {
          const dot = prev.nx * nx + prev.ny * ny + prev.nz * nz;
          if (dot <= thresholdDot) {
            emitted.push(
              pos[prev.v0 * 3]!,
              pos[prev.v0 * 3 + 1]!,
              pos[prev.v0 * 3 + 2]!,
              pos[prev.v1 * 3]!,
              pos[prev.v1 * 3 + 1]!,
              pos[prev.v1 * 3 + 2]!,
            );
          }
          edgeMap.set(key, null);
        }
      }
    }
  }

  for (const pending of edgeMap.values()) {
    if (pending) {
      emitted.push(
        pos[pending.v0 * 3]!,
        pos[pending.v0 * 3 + 1]!,
        pos[pending.v0 * 3 + 2]!,
        pos[pending.v1 * 3]!,
        pos[pending.v1 * 3 + 1]!,
        pos[pending.v1 * 3 + 2]!,
      );
    }
  }

  return new Float32Array(emitted);
}

/** Builds a creased surface geometry from flat triangle corner tuples with ground-plan `(x, z)` UVs. */
export function surfaceTrianglesGeometry3D(
  corners: readonly Vec3Tuple[],
  creaseAngleRad = (40 * Math.PI) / 180,
): Geometry3D {
  const positions = new Float32Array(corners.length * 3);
  const uvs = new Float32Array(corners.length * 2);
  for (let i = 0; i < corners.length; i++) {
    const c = corners[i]!;
    positions[i * 3] = c[0];
    positions[i * 3 + 1] = c[1];
    positions[i * 3 + 2] = c[2];
    uvs[i * 2] = c[0];
    uvs[i * 2 + 1] = c[2];
  }
  return toCreasedNormals3D(new Geometry3D({ positions, uvs }), creaseAngleRad);
}

// ---------------------------------------------------------------------------
// Parametric 3D Geometry Builders (Outward CCW Right-Handed Winding)
// ---------------------------------------------------------------------------

/**
 * Creates a 24-vertex world-space AABB in standard `+X, -X, +Y, -Y, +Z, -Z` face order
 * (matching `bakeStaticAoAtlas` face UV layout) with world-meter UVs:
 * - `±X` -> `(z, y)`
 * - `±Y` -> `(x, z)`
 * - `±Z` -> `(x, y)`
 */
export function worldBoxGeometry3D(
  min: Vec3Tuple,
  max: Vec3Tuple,
  faceAoUvs?: Float32Array,
  faceUvOffset = 0,
): Geometry3D {
  const positions = new Float32Array(24 * 3);
  const normals = new Float32Array(24 * 3);
  const uvs = new Float32Array(24 * 2);
  const aoUvs = new Float32Array(24 * 2);
  const indices = new Uint32Array(36);

  // Metric UV axes per face: ±X -> (2, 1), ±Y -> (0, 2), ±Z -> (0, 1)
  const metricAxes: readonly [number, number][] = [
    [2, 1],
    [2, 1],
    [0, 2],
    [0, 2],
    [0, 1],
    [0, 1],
  ];

  const pt: [number, number, number] = [0, 0, 0];
  for (let localFace = 0; localFace < 6; localFace++) {
    const axis = localFace >> 1;
    const sign = (localFace & 1) !== 0 ? -1 : 1;
    const uAxis = (axis + 1) % 3;
    const vAxis = (axis + 2) % 3;
    const plane = sign > 0 ? max[axis]! : min[axis]!;
    const [mU, mV] = metricAxes[localFace]!;
    const vBase = localFace * 4;

    for (let corner = 0; corner < 4; corner++) {
      const tu = corner & 1; // 0, 1, 0, 1
      const tv = corner >> 1; // 0, 0, 1, 1
      pt[axis] = plane;
      pt[uAxis] = tu === 0 ? min[uAxis]! : max[uAxis]!;
      pt[vAxis] = tv === 0 ? min[vAxis]! : max[vAxis]!;

      const vi = vBase + corner;
      positions[vi * 3] = pt[0];
      positions[vi * 3 + 1] = pt[1];
      positions[vi * 3 + 2] = pt[2];

      normals[vi * 3] = axis === 0 ? sign : 0;
      normals[vi * 3 + 1] = axis === 1 ? sign : 0;
      normals[vi * 3 + 2] = axis === 2 ? sign : 0;

      uvs[vi * 2] = pt[mU]! - min[mU]!;
      uvs[vi * 2 + 1] = pt[mV]! - min[mV]!;

      if (faceAoUvs) {
        aoUvs[vi * 2] = faceAoUvs[faceUvOffset + vi * 2] ?? 0;
        aoUvs[vi * 2 + 1] = faceAoUvs[faceUvOffset + vi * 2 + 1] ?? 0;
      }
    }

    const iOff = localFace * 6;
    // Since (uAxis, vAxis, axis) is a cyclic right-handed triple, e_u x e_v = +e_axis.
    if (sign > 0) {
      indices[iOff] = vBase;
      indices[iOff + 1] = vBase + 1;
      indices[iOff + 2] = vBase + 3;
      indices[iOff + 3] = vBase;
      indices[iOff + 4] = vBase + 3;
      indices[iOff + 5] = vBase + 2;
    } else {
      indices[iOff] = vBase;
      indices[iOff + 1] = vBase + 3;
      indices[iOff + 2] = vBase + 1;
      indices[iOff + 3] = vBase;
      indices[iOff + 4] = vBase + 2;
      indices[iOff + 5] = vBase + 3;
    }
  }

  return new Geometry3D({ positions, normals, uvs, aoUvs, indices });
}

/** Creates a 24-vertex box centered at the origin with normalized `[0..1]` face UVs. */
export function boxGeometry3D(width = 1, height = 1, depth = 1): Geometry3D {
  const hx = width * 0.5;
  const hy = height * 0.5;
  const hz = depth * 0.5;
  const geom = worldBoxGeometry3D([-hx, -hy, -hz], [hx, hy, hz]);
  const sizes: readonly [number, number][] = [
    [depth, height],
    [depth, height],
    [width, depth],
    [width, depth],
    [width, height],
    [width, height],
  ];
  for (let f = 0; f < 6; f++) {
    const [su, sv] = sizes[f]!;
    for (let c = 0; c < 4; c++) {
      const vi = f * 4 + c;
      geom.uvs[vi * 2] = su > 1e-8 ? geom.uvs[vi * 2]! / su : 0;
      geom.uvs[vi * 2 + 1] = sv > 1e-8 ? geom.uvs[vi * 2 + 1]! / sv : 0;
    }
  }
  return geom;
}

/** Creates a quad in the XY plane facing `+Z`, centered at origin, with `[0..1]` UVs. */
export function planeGeometry3D(width = 1, height = 1): Geometry3D {
  const hx = width * 0.5;
  const hy = height * 0.5;
  const positions = new Float32Array([-hx, -hy, 0, hx, -hy, 0, hx, hy, 0, -hx, hy, 0]);
  const normals = new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
  return new Geometry3D({ positions, normals, uvs, indices });
}

/** Creates a filled disc in the XY plane facing `+Z`. */
export function circleGeometry3D(radius = 1, segments = 16): Geometry3D {
  const segs = Math.max(3, segments | 0);
  const vCount = segs + 2;
  const positions = new Float32Array(vCount * 3);
  const normals = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const indices = new Uint32Array(segs * 3);

  normals[2] = 1;
  uvs[0] = 0.5;
  uvs[1] = 0.5;

  for (let s = 0; s <= segs; s++) {
    const theta = (s / segs) * Math.PI * 2;
    const c = Math.cos(theta);
    const sn = Math.sin(theta);
    const vi = s + 1;
    positions[vi * 3] = radius * c;
    positions[vi * 3 + 1] = radius * sn;
    positions[vi * 3 + 2] = 0;
    normals[vi * 3 + 2] = 1;
    uvs[vi * 2] = 0.5 + 0.5 * c;
    uvs[vi * 2 + 1] = 0.5 + 0.5 * sn;
  }

  for (let s = 0; s < segs; s++) {
    indices[s * 3] = 0;
    indices[s * 3 + 1] = s + 1;
    indices[s * 3 + 2] = s + 2;
  }

  return new Geometry3D({ positions, normals, uvs, indices });
}

/** Creates a flat annulus ring in the XY plane facing `+Z`. */
export function ringGeometry3D(
  innerRadius = 0.5,
  outerRadius = 1,
  thetaSegments = 32,
): Geometry3D {
  const segs = Math.max(3, thetaSegments | 0);
  const vCount = (segs + 1) * 2;
  const positions = new Float32Array(vCount * 3);
  const normals = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const indices = new Uint32Array(segs * 6);
  const invOuter = outerRadius > 1e-8 ? 0.5 / outerRadius : 0;

  for (let s = 0; s <= segs; s++) {
    const theta = (s / segs) * Math.PI * 2;
    const c = Math.cos(theta);
    const sn = Math.sin(theta);
    const iIn = s * 2;
    const iOut = s * 2 + 1;

    positions[iIn * 3] = innerRadius * c;
    positions[iIn * 3 + 1] = innerRadius * sn;
    normals[iIn * 3 + 2] = 1;
    uvs[iIn * 2] = 0.5 + innerRadius * c * invOuter;
    uvs[iIn * 2 + 1] = 0.5 + innerRadius * sn * invOuter;

    positions[iOut * 3] = outerRadius * c;
    positions[iOut * 3 + 1] = outerRadius * sn;
    normals[iOut * 3 + 2] = 1;
    uvs[iOut * 2] = 0.5 + outerRadius * c * invOuter;
    uvs[iOut * 2 + 1] = 0.5 + outerRadius * sn * invOuter;
  }

  for (let s = 0; s < segs; s++) {
    const i0 = s * 2;
    const o0 = s * 2 + 1;
    const i1 = (s + 1) * 2;
    const o1 = (s + 1) * 2 + 1;
    const off = s * 6;
    indices[off] = i0;
    indices[off + 1] = o0;
    indices[off + 2] = o1;
    indices[off + 3] = i0;
    indices[off + 4] = o1;
    indices[off + 5] = i1;
  }

  return new Geometry3D({ positions, normals, uvs, indices });
}

/** Creates a UV sphere centered at the origin with outward CCW right-handed winding. */
export function sphereGeometry3D(
  radius = 1,
  widthSegments = 20,
  heightSegments = 12,
): Geometry3D {
  const wSegs = Math.max(3, widthSegments | 0);
  const hSegs = Math.max(2, heightSegments | 0);
  const stride = wSegs + 1;
  const vCount = (hSegs + 1) * stride;
  const positions = new Float32Array(vCount * 3);
  const normals = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const indexList: number[] = [];

  for (let iy = 0; iy <= hSegs; iy++) {
    const v = iy / hSegs;
    const phi = v * Math.PI;
    const sinPhi = Math.sin(phi);
    const cosPhi = Math.cos(phi);
    for (let ix = 0; ix <= wSegs; ix++) {
      const u = ix / wSegs;
      const theta = u * Math.PI * 2;
      const nx = -Math.cos(theta) * sinPhi;
      const ny = cosPhi;
      const nz = Math.sin(theta) * sinPhi;
      const vi = iy * stride + ix;
      positions[vi * 3] = radius * nx;
      positions[vi * 3 + 1] = radius * ny;
      positions[vi * 3 + 2] = radius * nz;
      normals[vi * 3] = nx;
      normals[vi * 3 + 1] = ny;
      normals[vi * 3 + 2] = nz;
      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = 1 - v;
    }
  }

  for (let iy = 0; iy < hSegs; iy++) {
    for (let ix = 0; ix < wSegs; ix++) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = (iy + 1) * stride + ix;
      const d = c + 1;
      if (iy !== 0) indexList.push(a, c, b);
      if (iy !== hSegs - 1) indexList.push(b, c, d);
    }
  }

  return new Geometry3D({
    positions,
    normals,
    uvs,
    indices: new Uint32Array(indexList),
  });
}

/** Creates a subdivided icosahedron projected onto a sphere of `radius`. */
export function icosahedronGeometry3D(radius = 1, detail = 1): Geometry3D {
  const t = (1 + Math.sqrt(5)) * 0.5;
  const rawVerts: readonly Vec3Tuple[] = (
    [
      [-1, t, 0],
      [1, t, 0],
      [-1, -t, 0],
      [1, -t, 0],
      [0, -1, t],
      [0, 1, t],
      [0, -1, -t],
      [0, 1, -t],
      [t, 0, -1],
      [t, 0, 1],
      [-t, 0, -1],
      [-t, 0, 1],
    ] as const
  ).map(([x, y, z]): Vec3Tuple => {
    const len = Math.hypot(x, y, z);
    return [x / len, y / len, z / len];
  });

  const baseFaces: readonly [number, number, number][] = [
    [0, 11, 5],
    [0, 5, 1],
    [0, 1, 7],
    [0, 7, 10],
    [0, 10, 11],
    [1, 5, 9],
    [5, 11, 4],
    [11, 10, 2],
    [10, 7, 6],
    [7, 1, 8],
    [3, 9, 4],
    [3, 4, 2],
    [3, 2, 6],
    [3, 6, 8],
    [3, 8, 9],
    [4, 9, 5],
    [2, 4, 11],
    [6, 2, 10],
    [8, 6, 7],
    [9, 8, 1],
  ];

  const cols = Math.max(1, (detail | 0) + 1);
  const posList: number[] = [];
  const nrmList: number[] = [];
  const uvList: number[] = [];

  const pushSphericalVertex = (x: number, y: number, z: number): void => {
    const len = Math.hypot(x, y, z) || 1;
    const nx = x / len;
    const ny = y / len;
    const nz = z / len;
    posList.push(nx * radius, ny * radius, nz * radius);
    nrmList.push(nx, ny, nz);
    uvList.push(Math.atan2(nz, -nx) / (Math.PI * 2) + 0.5, Math.asin(clamp(ny, -1, 1)) / Math.PI + 0.5);
  };

  for (const [ia, ib, ic] of baseFaces) {
    const a = rawVerts[ia]!;
    const b = rawVerts[ib]!;
    const c = rawVerts[ic]!;
    const grid: Vec3Tuple[][] = [];

    for (let i = 0; i <= cols; i++) {
      const row: Vec3Tuple[] = [];
      const aj: Vec3Tuple = [
        a[0] + ((c[0] - a[0]) * i) / cols,
        a[1] + ((c[1] - a[1]) * i) / cols,
        a[2] + ((c[2] - a[2]) * i) / cols,
      ];
      const bj: Vec3Tuple = [
        b[0] + ((c[0] - b[0]) * i) / cols,
        b[1] + ((c[1] - b[1]) * i) / cols,
        b[2] + ((c[2] - b[2]) * i) / cols,
      ];
      const segments = cols - i;
      for (let j = 0; j <= segments; j++) {
        if (j === 0 && i === cols) {
          row.push(aj);
        } else {
          const f = j / segments;
          row.push([
            aj[0] + (bj[0] - aj[0]) * f,
            aj[1] + (bj[1] - aj[1]) * f,
            aj[2] + (bj[2] - aj[2]) * f,
          ]);
        }
      }
      grid.push(row);
    }

    for (let i = 0; i < cols; i++) {
      for (let j = 0; j < 2 * (cols - i) - 1; j++) {
        const k = Math.floor(j / 2);
        let p0: Vec3Tuple;
        let p1: Vec3Tuple;
        let p2: Vec3Tuple;
        if (j % 2 === 0) {
          p0 = grid[i]![k + 1]!;
          p1 = grid[i + 1]![k]!;
          p2 = grid[i]![k]!;
        } else {
          p0 = grid[i]![k + 1]!;
          p1 = grid[i + 1]![k + 1]!;
          p2 = grid[i + 1]![k]!;
        }
        // Verify outward CCW winding against radial sum
        const abx = p1[0] - p0[0];
        const aby = p1[1] - p0[1];
        const abz = p1[2] - p0[2];
        const acx = p2[0] - p0[0];
        const acy = p2[1] - p0[1];
        const acz = p2[2] - p0[2];
        const nx = aby * acz - abz * acy;
        const ny = abz * acx - abx * acz;
        const nz = abx * acy - aby * acx;
        if (nx * (p0[0] + p1[0] + p2[0]) + ny * (p0[1] + p1[1] + p2[1]) + nz * (p0[2] + p1[2] + p2[2]) < 0) {
          const tmp = p1;
          p1 = p2;
          p2 = tmp;
        }
        pushSphericalVertex(p0[0], p0[1], p0[2]);
        pushSphericalVertex(p1[0], p1[1], p1[2]);
        pushSphericalVertex(p2[0], p2[1], p2[2]);
      }
    }
  }

  return new Geometry3D({
    positions: new Float32Array(posList),
    normals: new Float32Array(nrmList),
    uvs: new Float32Array(uvList),
  });
}

/** Creates a cylinder/frustum centered at the origin (`y in [-height/2, +height/2]`) with optional end caps. */
export function cylinderGeometry3D(
  radiusTop = 1,
  radiusBottom = 1,
  height = 1,
  radialSegments = 14,
  openEnded = false,
): Geometry3D {
  const segs = Math.max(3, radialSegments | 0);
  const halfH = height * 0.5;
  const posList: number[] = [];
  const nrmList: number[] = [];
  const uvList: number[] = [];
  const idxList: number[] = [];

  const slope = height > 1e-8 ? (radiusBottom - radiusTop) / height : 0;

  // Torso vertices: 2 rows (top iy=0, bottom iy=1) of (segs + 1) vertices
  for (let iy = 0; iy <= 1; iy++) {
    const v = iy;
    const y = halfH - v * height;
    const r = iy === 0 ? radiusTop : radiusBottom;
    for (let ix = 0; ix <= segs; ix++) {
      const u = ix / segs;
      const theta = u * Math.PI * 2;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      posList.push(r * sinT, y, r * cosT);
      const nLen = Math.hypot(sinT, slope, cosT) || 1;
      nrmList.push(sinT / nLen, slope / nLen, cosT / nLen);
      uvList.push(u, 1 - v);
    }
  }

  const stride = segs + 1;
  for (let ix = 0; ix < segs; ix++) {
    const a = ix;
    const b = ix + 1;
    const c = stride + ix;
    const d = stride + ix + 1;
    idxList.push(a, c, b, b, c, d);
  }

  if (!openEnded) {
    if (radiusTop > 0) {
      const centerIdx = posList.length / 3;
      posList.push(0, halfH, 0);
      nrmList.push(0, 1, 0);
      uvList.push(0.5, 0.5);
      for (let ix = 0; ix <= segs; ix++) {
        const theta = (ix / segs) * Math.PI * 2;
        const sinT = Math.sin(theta);
        const cosT = Math.cos(theta);
        posList.push(radiusTop * sinT, halfH, radiusTop * cosT);
        nrmList.push(0, 1, 0);
        uvList.push(0.5 + 0.5 * sinT, 0.5 + 0.5 * cosT);
      }
      for (let ix = 0; ix < segs; ix++) {
        idxList.push(centerIdx, centerIdx + 1 + ix, centerIdx + 2 + ix);
      }
    }
    if (radiusBottom > 0) {
      const centerIdx = posList.length / 3;
      posList.push(0, -halfH, 0);
      nrmList.push(0, -1, 0);
      uvList.push(0.5, 0.5);
      for (let ix = 0; ix <= segs; ix++) {
        const theta = (ix / segs) * Math.PI * 2;
        const sinT = Math.sin(theta);
        const cosT = Math.cos(theta);
        posList.push(radiusBottom * sinT, -halfH, radiusBottom * cosT);
        nrmList.push(0, -1, 0);
        uvList.push(0.5 + 0.5 * sinT, 0.5 - 0.5 * cosT);
      }
      for (let ix = 0; ix < segs; ix++) {
        idxList.push(centerIdx, centerIdx + 2 + ix, centerIdx + 1 + ix);
      }
    }
  }

  return new Geometry3D({
    positions: new Float32Array(posList),
    normals: new Float32Array(nrmList),
    uvs: new Float32Array(uvList),
    indices: new Uint32Array(idxList),
  });
}

/** Creates a capsule centered at the origin with total height `cylinderLength + 2 * radius`. */
export function capsuleGeometry3D(
  radius = 0.5,
  cylinderLength = 1,
  capSegments = 5,
  radialSegments = 16,
): Geometry3D {
  const cSegs = Math.max(2, capSegments | 0);
  const rSegs = Math.max(3, radialSegments | 0);
  const halfCyl = cylinderLength * 0.5;

  interface RingSpec {
    readonly r: number;
    readonly y: number;
    readonly ny: number;
    readonly nr: number;
  }
  const rings: RingSpec[] = [];

  // North hemisphere: alpha from 0 (pole) to pi/2 (equator)
  for (let i = 0; i <= cSegs; i++) {
    const alpha = ((i / cSegs) * Math.PI) * 0.5;
    const sinA = Math.sin(alpha);
    const cosA = Math.cos(alpha);
    rings.push({ r: radius * sinA, y: halfCyl + radius * cosA, ny: cosA, nr: sinA });
  }
  // South hemisphere: alpha from pi/2 to pi
  const startSouth = cylinderLength > 1e-8 ? 0 : 1;
  for (let i = startSouth; i <= cSegs; i++) {
    const alpha = Math.PI * 0.5 + ((i / cSegs) * Math.PI) * 0.5;
    const sinA = Math.sin(alpha);
    const cosA = Math.cos(alpha);
    rings.push({ r: radius * sinA, y: -halfCyl + radius * cosA, ny: cosA, nr: sinA });
  }

  const rowCount = rings.length;
  const stride = rSegs + 1;
  const vCount = rowCount * stride;
  const positions = new Float32Array(vCount * 3);
  const normals = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const idxList: number[] = [];

  for (let iy = 0; iy < rowCount; iy++) {
    const ring = rings[iy]!;
    const v = iy / (rowCount - 1);
    for (let ix = 0; ix <= rSegs; ix++) {
      const u = ix / rSegs;
      const theta = u * Math.PI * 2;
      const sinT = Math.sin(theta);
      const cosT = Math.cos(theta);
      const vi = iy * stride + ix;
      positions[vi * 3] = ring.r * sinT;
      positions[vi * 3 + 1] = ring.y;
      positions[vi * 3 + 2] = ring.r * cosT;
      normals[vi * 3] = ring.nr * sinT;
      normals[vi * 3 + 1] = ring.ny;
      normals[vi * 3 + 2] = ring.nr * cosT;
      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = 1 - v;
    }
  }

  for (let iy = 0; iy + 1 < rowCount; iy++) {
    for (let ix = 0; ix < rSegs; ix++) {
      const a = iy * stride + ix;
      const b = a + 1;
      const c = (iy + 1) * stride + ix;
      const d = c + 1;
      if (iy !== 0) idxList.push(a, c, b);
      if (iy !== rowCount - 2) idxList.push(b, c, d);
    }
  }

  return new Geometry3D({
    positions,
    normals,
    uvs,
    indices: new Uint32Array(idxList),
  });
}

/** Revolves a 2D `[radius, y]` profile around the Y axis with smooth welded normals. */
export function latheGeometry3D(
  profile: readonly (readonly [radius: number, y: number])[],
  segments = 24,
): Geometry3D {
  if (profile.length < 2) return new Geometry3D();
  const segs = Math.max(3, segments | 0);

  // Determine profile orientation relative to Y axis so faces always wind outward
  let signedIntegral = 0;
  for (let j = 0; j + 1 < profile.length; j++) {
    const p0 = profile[j]!;
    const p1 = profile[j + 1]!;
    signedIntegral += (p0[0] + p1[0]) * (p1[1] - p0[1]);
  }
  const ordered = signedIntegral < 0 ? [...profile].reverse() : profile;

  const np = ordered.length;
  const vCount = (segs + 1) * np;
  const positions = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const idxList: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const u = i / segs;
    const phi = u * Math.PI * 2;
    const sinP = Math.sin(phi);
    const cosP = Math.cos(phi);
    for (let j = 0; j < np; j++) {
      const [r, y] = ordered[j]!;
      const vi = i * np + j;
      positions[vi * 3] = r * sinP;
      positions[vi * 3 + 1] = y;
      positions[vi * 3 + 2] = r * cosP;
      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = np > 1 ? j / (np - 1) : 0;
    }
  }

  for (let i = 0; i < segs; i++) {
    for (let j = 0; j + 1 < np; j++) {
      const base = i * np + j;
      const a = base;
      const b = base + np;
      const c = base + np + 1;
      const d = base + 1;
      idxList.push(a, b, d, b, c, d);
    }
  }

  return mergeVertices3D(
    new Geometry3D({
      positions,
      uvs,
      indices: new Uint32Array(idxList),
    }),
    1e-5,
  );
}

/** Smooth 3D Catmull-Rom spline supporting both uniform `'catmullrom'` and `'centripetal'` parameterization. */
export class CatmullRomCurve3D {
  readonly points: readonly [number, number, number][];
  readonly closed: boolean;
  readonly curveType: 'catmullrom' | 'centripetal';
  readonly tension: number;

  constructor(
    points: readonly Vec3Tuple[],
    closed = false,
    curveType: 'catmullrom' | 'centripetal' = 'catmullrom',
    tension = 0.5,
  ) {
    this.points = points.map(([x, y, z]): [number, number, number] => [x, y, z]);
    this.closed = closed;
    this.curveType = curveType;
    this.tension = tension;
  }

  getPoint(t: number): [number, number, number] {
    const pts = this.points;
    const l = pts.length;
    if (l === 0) return [0, 0, 0];
    if (l === 1) return [...pts[0]!];

    const u = clamp(t, 0, 1);
    const segCount = this.closed ? l : l - 1;
    const p = segCount * u;
    let intPoint = Math.floor(p);
    let weight = p - intPoint;

    if (this.closed) {
      intPoint = ((intPoint % l) + l) % l;
    } else if (weight === 0 && intPoint === l - 1) {
      intPoint = l - 2;
      weight = 1;
    }

    let p0: Vec3Tuple;
    let p3: Vec3Tuple;
    if (this.closed || intPoint > 0) {
      p0 = pts[(intPoint - 1 + l) % l]!;
    } else {
      const a = pts[0]!;
      const b = pts[1]!;
      p0 = [a[0] + (a[0] - b[0]), a[1] + (a[1] - b[1]), a[2] + (a[2] - b[2])];
    }

    const p1 = pts[intPoint % l]!;
    const p2 = pts[(intPoint + 1) % l]!;

    if (this.closed || intPoint + 2 < l) {
      p3 = pts[(intPoint + 2) % l]!;
    } else {
      const a = pts[l - 1]!;
      const b = pts[l - 2]!;
      p3 = [a[0] + (a[0] - b[0]), a[1] + (a[1] - b[1]), a[2] + (a[2] - b[2])];
    }

    if (this.curveType === 'centripetal') {
      let dt0 = Math.pow(distSq3(p0, p1), 0.25);
      let dt1 = Math.pow(distSq3(p1, p2), 0.25);
      let dt2 = Math.pow(distSq3(p2, p3), 0.25);
      if (dt1 < 1e-4) dt1 = 1.0;
      if (dt0 < 1e-4) dt0 = dt1;
      if (dt2 < 1e-4) dt2 = dt1;

      return [
        evalNonuniformCatmullRom(p0[0], p1[0], p2[0], p3[0], dt0, dt1, dt2, weight),
        evalNonuniformCatmullRom(p0[1], p1[1], p2[1], p3[1], dt0, dt1, dt2, weight),
        evalNonuniformCatmullRom(p0[2], p1[2], p2[2], p3[2], dt0, dt1, dt2, weight),
      ];
    }

    return [
      evalUniformCatmullRom(p0[0], p1[0], p2[0], p3[0], this.tension, weight),
      evalUniformCatmullRom(p0[1], p1[1], p2[1], p3[1], this.tension, weight),
      evalUniformCatmullRom(p0[2], p1[2], p2[2], p3[2], this.tension, weight),
    ];
  }

  getTangent(t: number): [number, number, number] {
    const delta = 1e-4;
    let t1 = t - delta;
    let t2 = t + delta;
    if (this.closed) {
      if (t1 < 0) t1 += 1;
      if (t2 > 1) t2 -= 1;
    } else {
      if (t1 < 0) t1 = 0;
      if (t2 > 1) t2 = 1;
    }
    const pt1 = this.getPoint(t1);
    const pt2 = this.getPoint(t2);
    const dx = pt2[0] - pt1[0];
    const dy = pt2[1] - pt1[1];
    const dz = pt2[2] - pt1[2];
    const len = Math.hypot(dx, dy, dz);
    return len > 1e-12 ? [dx / len, dy / len, dz / len] : [0, 0, 1];
  }
}

function distSq3(a: Vec3Tuple, b: Vec3Tuple): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  const dz = a[2] - b[2];
  return dx * dx + dy * dy + dz * dz;
}

function evalCubicPoly(x0: number, x1: number, t0: number, t1: number, t: number): number {
  const c0 = x0;
  const c1 = t0;
  const c2 = -3 * x0 + 3 * x1 - 2 * t0 - t1;
  const c3 = 2 * x0 - 2 * x1 + t0 + t1;
  return ((c3 * t + c2) * t + c1) * t + c0;
}

function evalUniformCatmullRom(
  x0: number,
  x1: number,
  x2: number,
  x3: number,
  tension: number,
  t: number,
): number {
  return evalCubicPoly(x1, x2, tension * (x2 - x0), tension * (x3 - x1), t);
}

function evalNonuniformCatmullRom(
  x0: number,
  x1: number,
  x2: number,
  x3: number,
  dt0: number,
  dt1: number,
  dt2: number,
  t: number,
): number {
  let t1 = (x1 - x0) / dt0 - (x2 - x0) / (dt0 + dt1) + (x2 - x1) / dt1;
  let t2 = (x2 - x1) / dt1 - (x3 - x1) / (dt1 + dt2) + (x3 - x2) / dt2;
  t1 *= dt1;
  t2 *= dt1;
  return evalCubicPoly(x1, x2, t1, t2, t);
}

/** Sweeps a circular cross-section along a `CatmullRomCurve3D` using twist-minimized parallel transport frames. */
export function tubeGeometry3D(
  curve: CatmullRomCurve3D,
  tubularSegments = 32,
  radius = 0.1,
  radialSegments = 8,
  closed = false,
): Geometry3D {
  const tSegs = Math.max(1, tubularSegments | 0);
  const rSegs = Math.max(3, radialSegments | 0);

  const tangents: [number, number, number][] = new Array(tSegs + 1);
  const frameNormals: [number, number, number][] = new Array(tSegs + 1);
  const binormals: [number, number, number][] = new Array(tSegs + 1);
  const centers: [number, number, number][] = new Array(tSegs + 1);

  for (let i = 0; i <= tSegs; i++) {
    const u = i / tSegs;
    centers[i] = curve.getPoint(u);
    tangents[i] = curve.getTangent(u);
  }

  // Initial orthogonal normal perpendicular to tangents[0]
  const t0 = tangents[0]!;
  const ax = Math.abs(t0[0]);
  const ay = Math.abs(t0[1]);
  const az = Math.abs(t0[2]);
  let ref: Vec3Tuple = [1, 0, 0];
  if (ay <= ax && ay <= az) ref = [0, 1, 0];
  else if (az <= ax && az <= ay) ref = [0, 0, 1];

  const b0 = normalize3(cross3(t0, ref));
  const n0 = normalize3(cross3(b0, t0));
  frameNormals[0] = n0;
  binormals[0] = b0;

  for (let i = 1; i <= tSegs; i++) {
    const prevN = frameNormals[i - 1]!;
    const prevT = tangents[i - 1]!;
    const curT = tangents[i]!;
    const axis = cross3(prevT, curT);
    const axisLen = Math.hypot(axis[0], axis[1], axis[2]);
    if (axisLen > 1e-8) {
      const unitAxis: Vec3Tuple = [axis[0] / axisLen, axis[1] / axisLen, axis[2] / axisLen];
      const theta = Math.acos(clamp(dot3(prevT, curT), -1, 1));
      frameNormals[i] = normalize3(rotateAroundAxis3(prevN, unitAxis, theta));
    } else {
      frameNormals[i] = [...prevN];
    }
    binormals[i] = normalize3(cross3(curT, frameNormals[i]!));
  }

  if (closed) {
    let twist = Math.acos(clamp(dot3(frameNormals[0]!, frameNormals[tSegs]!), -1, 1));
    if (dot3(tangents[0]!, cross3(frameNormals[0]!, frameNormals[tSegs]!)) > 0) {
      twist = -twist;
    }
    for (let i = 1; i <= tSegs; i++) {
      const angle = (twist * i) / tSegs;
      frameNormals[i] = normalize3(rotateAroundAxis3(frameNormals[i]!, tangents[i]!, angle));
      binormals[i] = normalize3(cross3(tangents[i]!, frameNormals[i]!));
    }
  }

  const stride = rSegs + 1;
  const vCount = (tSegs + 1) * stride;
  const positions = new Float32Array(vCount * 3);
  const normals = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const idxList: number[] = [];

  for (let i = 0; i <= tSegs; i++) {
    const P = centers[i]!;
    const N = frameNormals[i]!;
    const B = binormals[i]!;
    const u = i / tSegs;
    for (let j = 0; j <= rSegs; j++) {
      const v = (j / rSegs) * Math.PI * 2;
      const cv = Math.cos(v);
      const sv = Math.sin(v);
      const nx = cv * N[0] + sv * B[0];
      const ny = cv * N[1] + sv * B[1];
      const nz = cv * N[2] + sv * B[2];
      const vi = i * stride + j;
      positions[vi * 3] = P[0] + radius * nx;
      positions[vi * 3 + 1] = P[1] + radius * ny;
      positions[vi * 3 + 2] = P[2] + radius * nz;
      normals[vi * 3] = nx;
      normals[vi * 3 + 1] = ny;
      normals[vi * 3 + 2] = nz;
      uvs[vi * 2] = u;
      uvs[vi * 2 + 1] = j / rSegs;
    }
  }

  for (let i = 0; i < tSegs; i++) {
    for (let j = 0; j < rSegs; j++) {
      const a = i * stride + j;
      const b = i * stride + j + 1;
      const c = (i + 1) * stride + j + 1;
      const d = (i + 1) * stride + j;
      idxList.push(a, b, c, a, c, d);
    }
  }

  return mergeVertices3D(
    new Geometry3D({
      positions,
      normals,
      uvs,
      indices: new Uint32Array(idxList),
    }),
    1e-5,
  );
}

/**
 * Lofts a smooth skin through ordered rings of equal point count, automatically
 * checking ring orientation on closed tubes so faces point outward, and welding seams.
 */
export function loftGeometry3D(
  rings: readonly (readonly Vec3Tuple[])[],
  closed = true,
): Geometry3D {
  if (rings.length < 2) return new Geometry3D();
  const count = rings[0]!.length;
  if (count < 2) return new Geometry3D();

  const ringCount = rings.length;
  const vCount = ringCount * count;
  const positions = new Float32Array(vCount * 3);
  const uvs = new Float32Array(vCount * 2);
  const ringCenters: [number, number, number][] = new Array(ringCount);

  for (let k = 0; k < ringCount; k++) {
    const ring = rings[k]!;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    for (let i = 0; i < count; i++) {
      const pt = ring[i]!;
      const vi = k * count + i;
      positions[vi * 3] = pt[0];
      positions[vi * 3 + 1] = pt[1];
      positions[vi * 3 + 2] = pt[2];
      uvs[vi * 2] = i / count;
      uvs[vi * 2 + 1] = k / (ringCount - 1);
      cx += pt[0];
      cy += pt[1];
      cz += pt[2];
    }
    ringCenters[k] = [cx / count, cy / count, cz / count];
  }

  const index: number[] = [];
  let outwardVote = 0;

  for (let k = 0; k + 1 < ringCount; k++) {
    const c0 = ringCenters[k]!;
    const c1 = ringCenters[k + 1]!;
    const mx = (c0[0] + c1[0]) * 0.5;
    const my = (c0[1] + c1[1]) * 0.5;
    const mz = (c0[2] + c1[2]) * 0.5;

    for (let i = 0; i < (closed ? count : count - 1); i++) {
      const j = (i + 1) % count;
      const a = k * count + i;
      const b = k * count + j;
      const c = (k + 1) * count + j;
      const d = (k + 1) * count + i;
      index.push(a, b, c, a, c, d);

      if (closed) {
        outwardVote += triangleOutwardDot(positions, a, b, c, mx, my, mz);
        outwardVote += triangleOutwardDot(positions, a, c, d, mx, my, mz);
      }
    }
  }

  if (closed && outwardVote < -1e-9) {
    for (let t = 0; t + 2 < index.length; t += 3) {
      const tmp = index[t + 1]!;
      index[t + 1] = index[t + 2]!;
      index[t + 2] = tmp;
    }
  }

  return mergeVertices3D(
    new Geometry3D({
      positions,
      uvs,
      indices: new Uint32Array(index),
    }),
    1e-5,
  );
}

function triangleOutwardDot(
  pos: Float32Array,
  ia: number,
  ib: number,
  ic: number,
  mx: number,
  my: number,
  mz: number,
): number {
  const ax = pos[ia * 3]!;
  const ay = pos[ia * 3 + 1]!;
  const az = pos[ia * 3 + 2]!;
  const bx = pos[ib * 3]!;
  const by = pos[ib * 3 + 1]!;
  const bz = pos[ib * 3 + 2]!;
  const cx = pos[ic * 3]!;
  const cy = pos[ic * 3 + 1]!;
  const cz = pos[ic * 3 + 2]!;
  const nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
  const ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
  const nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const tx = (ax + bx + cx) / 3 - mx;
  const ty = (ay + by + cy) / 3 - my;
  const tz = (az + bz + cz) / 3 - mz;
  return nx * tx + ny * ty + nz * tz;
}

function signedPower(value: number, power: number): number {
  return Math.sign(value) * Math.pow(Math.abs(value), power);
}

/** Evaluates a 2D superellipse point at angle `turnRad` (`roundPower = 1` is an ellipse; towards `0` is a rounded rectangle). */
export function superellipsePoints2D(
  halfX: number,
  halfY: number,
  turnRad: number,
  roundPower: number,
): [number, number] {
  return [
    halfX * signedPower(Math.cos(turnRad), roundPower),
    halfY * signedPower(Math.sin(turnRad), roundPower),
  ];
}

/** Builds `count` points around a superellipse in the XY plane at `z`, starting at the bottom (`-pi/2`) and going via `+X`. */
export function superellipseRing3D(
  halfX: number,
  halfY: number,
  z: number,
  roundPower = 1,
  count = 32,
  middleY = 0,
): [number, number, number][] {
  return Array.from({ length: count }, (_, i): [number, number, number] => {
    const [x, y] = superellipsePoints2D(
      halfX,
      halfY,
      (i / count) * Math.PI * 2 - Math.PI * 0.5,
      roundPower,
    );
    return [x, middleY + y, z];
  });
}

/**
 * Builds a horizontal stadium loop at `y`: two straight sides `halfLength` either side of center along Z,
 * joined by semicircles of `radius`, wound so upward lofts face outward.
 */
export function stadiumRing3D(
  halfLength: number,
  radius: number,
  y: number,
  arcSteps = 14,
  sideSteps = 4,
): [number, number, number][] {
  const points: [number, number, number][] = [];
  for (const end of [1, -1] as const) {
    for (let i = 0; i < sideSteps; i++) {
      points.push([
        end * radius,
        y,
        end * (-halfLength + (2 * halfLength * i) / sideSteps),
      ]);
    }
    for (let i = 0; i < arcSteps; i++) {
      const turn = (i / arcSteps) * Math.PI;
      points.push([
        end * radius * Math.cos(turn),
        y,
        end * (halfLength + radius * Math.sin(turn)),
      ]);
    }
  }
  return points.reverse();
}

/** Builds a smooth 3D superellipsoid ("cushion/blob") with half-extents `half` and exponent `roundPower`. */
export function superellipseBlob3D(
  half: Vec3Tuple,
  roundPower = 1,
  around = 20,
  tall = 12,
): Geometry3D {
  const sphere = sphereGeometry3D(1, around, tall);
  const pos = sphere.positions;
  for (let i = 0; i < pos.length; i += 3) {
    const x = pos[i]!;
    const y = pos[i + 1]!;
    const z = pos[i + 2]!;
    const up = Math.asin(clamp(y, -1, 1));
    const turn = Math.atan2(z, x);
    const out = signedPower(Math.cos(up), roundPower);
    pos[i] = half[0] * out * signedPower(Math.cos(turn), roundPower);
    pos[i + 1] = half[1] * signedPower(Math.sin(up), roundPower);
    pos[i + 2] = half[2] * out * signedPower(Math.sin(turn), roundPower);
  }
  return mergeVertices3D(sphere, 1e-5);
}

export interface SweepRib3D {
  readonly at: Vec3Tuple;
  readonly across: number;
  readonly up: number;
}

/**
 * Sweeps a superellipse cross-section through an ordered spine of `ribs` (`across` along X, `up` perpendicular to spine).
 */
export function sweepRibsGeometry3D(
  ribs: readonly SweepRib3D[],
  steps = 6,
  around = 20,
  roundPower = 1,
): Geometry3D {
  if (ribs.length < 2) return new Geometry3D();
  const spine = new CatmullRomCurve3D(
    ribs.map((r) => r.at),
    false,
    'catmullrom',
    0.5,
  );
  const sizes = new CatmullRomCurve3D(
    ribs.map((r): Vec3Tuple => [r.across, r.up, 0]),
    false,
    'catmullrom',
    0.5,
  );
  const count = (ribs.length - 1) * Math.max(1, steps | 0);
  const acrossAxis: Vec3Tuple = [1, 0, 0];

  const rings: [number, number, number][][] = Array.from({ length: count + 1 }, (_, i) => {
    const t = i / count;
    const middle = spine.getPoint(t);
    const tangent = spine.getTangent(t);
    const upAxis = normalize3(cross3(tangent, acrossAxis));
    const size = sizes.getPoint(t);
    const localRing = superellipseRing3D(
      Math.max(0, size[0]),
      Math.max(0, size[1]),
      0,
      roundPower,
      around,
    );
    return localRing.map(([px, py]): [number, number, number] => [
      middle[0] + acrossAxis[0] * px + upAxis[0] * py,
      middle[1] + acrossAxis[1] * px + upAxis[1] * py,
      middle[2] + acrossAxis[2] * px + upAxis[2] * py,
    ]);
  });

  return loftGeometry3D(rings, true);
}

// ---------------------------------------------------------------------------
// Internal 3D Vector Helpers
// ---------------------------------------------------------------------------

function dot3(a: Vec3Tuple, b: Vec3Tuple): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a: Vec3Tuple, b: Vec3Tuple): [number, number, number] {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normalize3(v: Vec3Tuple): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]);
  return len > 1e-12 ? [v[0] / len, v[1] / len, v[2] / len] : [0, 1, 0];
}

function rotateAroundAxis3(
  v: Vec3Tuple,
  axis: Vec3Tuple,
  angleRad: number,
): [number, number, number] {
  const c = Math.cos(angleRad);
  const s = Math.sin(angleRad);
  const kDotV = dot3(axis, v);
  const kCrossV = cross3(axis, v);
  return [
    v[0] * c + kCrossV[0] * s + axis[0] * kDotV * (1 - c),
    v[1] * c + kCrossV[1] * s + axis[1] * kDotV * (1 - c),
    v[2] * c + kCrossV[2] * s + axis[2] * kDotV * (1 - c),
  ];
}

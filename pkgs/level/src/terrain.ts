/**
 * Elliptical height-control-point terrain generator, exact triangle height sampling,
 * ray-terrain intersection, and triangulated terrain mesh builder.
 */

import type { TerrainControlPoint, TerrainData, Vec3Tuple } from './types.ts';

export interface TerrainBuildOptions {
  width: number;
  depth: number;
  spacing: number;
  baseHeight?: number;
  controlPoints?: readonly TerrainControlPoint[];
  paint?: number;
}

export interface TerrainMesh {
  /** Interleaved XYZ vertex positions (`vertexCount * 3`). */
  readonly positions: Float32Array;
  /** Interleaved XYZ unit normals (`vertexCount * 3`). */
  readonly normals: Float32Array;
  /** Interleaved UV coordinates (`vertexCount * 2`). */
  readonly uvs: Float32Array;
  /** CCW triangle indices (`triangleCount * 3`). */
  readonly indices: Uint32Array;
  readonly vertexCount: number;
  readonly triangleCount: number;
}

/**
 * Evaluates a single elliptical height control point at world `(x, z)`.
 * Deterministic C1 smooth falloff from flat plateau (`r <= flat`) to rim (`r = 1`).
 */
export function evaluateControlPoint(cp: TerrainControlPoint, x: number, z: number): number {
  const rx = cp.radiusX;
  const rz = cp.radiusZ;
  if (rx <= 0 || rz <= 0 || cp.height === 0) return 0;

  const dx = x - cp.x;
  const dz = z - cp.z;
  let lx = dx;
  let lz = dz;

  const angle = cp.angle ?? 0;
  if (angle !== 0) {
    const c = Math.cos(-angle);
    const s = Math.sin(-angle);
    lx = dx * c - dz * s;
    lz = dx * s + dz * c;
  }

  const nx = lx / rx;
  const nz = lz / rz;
  const rSq = nx * nx + nz * nz;
  if (rSq >= 1) return 0;

  const flat = Math.max(0, Math.min(0.9999, cp.flat ?? 0));
  const r = Math.sqrt(rSq);
  if (r <= flat) return cp.height;

  const t = (r - flat) / (1 - flat);
  const falloff = 1 - t * t * (3 - 2 * t);
  return cp.height * falloff;
}

/**
 * Evaluates the analytic height of a set of control points at `(x, z)`.
 */
export function sampleControlPoints(
  controlPoints: readonly TerrainControlPoint[],
  x: number,
  z: number,
  baseHeight = 0,
): number {
  let h = baseHeight;
  for (let i = 0; i < controlPoints.length; i++) {
    h += evaluateControlPoint(controlPoints[i]!, x, z);
  }
  return h;
}

/**
 * Compiles elliptical height control points into a deterministic `TerrainData` heightfield.
 */
export function buildTerrain(options: TerrainBuildOptions): TerrainData {
  const { width, depth, spacing, paint } = options;
  const baseHeight = options.baseHeight ?? 0;
  const controlPoints = options.controlPoints ?? [];

  if (width <= 0 || depth <= 0 || spacing <= 0) {
    throw new Error(`Invalid terrain dimensions: width=${width}, depth=${depth}, spacing=${spacing}`);
  }

  const cols = Math.round(width / spacing) + 1;
  const rows = Math.round(depth / spacing) + 1;
  const heights = new Float32Array(cols * rows);
  const halfW = width * 0.5;
  const halfD = depth * 0.5;

  for (let r = 0; r < rows; r++) {
    const z = r * spacing - halfD;
    const rowOff = r * cols;
    for (let c = 0; c < cols; c++) {
      const x = c * spacing - halfW;
      heights[rowOff + c] = sampleControlPoints(controlPoints, x, z, baseHeight);
    }
  }

  return {
    width,
    depth,
    spacing,
    baseHeight,
    heights,
    paint,
    controlPoints: controlPoints.length > 0 ? [...controlPoints] : undefined,
  };
}

/**
 * Exact deterministic height of `terrain` at `(x, z)` using barycentric triangle interpolation
 * matching the `buildTerrainMesh` diagonal split (`u + v <= 1`).
 */
export function terrainHeight(terrain: TerrainData, x: number, z: number): number {
  const { width, depth, spacing, heights } = terrain;
  const cols = Math.round(width / spacing) + 1;
  const rows = Math.round(depth / spacing) + 1;

  const gx = Math.max(0, Math.min(cols - 1, (x + width * 0.5) / spacing));
  const gz = Math.max(0, Math.min(rows - 1, (z + depth * 0.5) / spacing));

  const col = Math.min(cols - 2, Math.floor(gx));
  const row = Math.min(rows - 2, Math.floor(gz));
  const i = row * cols + col;
  const u = gx - col;
  const v = gz - row;

  const a = heights[i]!;
  const b = heights[i + 1]!;
  const c = heights[i + cols]!;
  const d = heights[i + cols + 1]!;

  return u + v <= 1
    ? a + (b - a) * u + (c - a) * v
    : d + (c - d) * (1 - u) + (b - d) * (1 - v);
}

/**
 * Unit surface normal of `terrain` at `(x, z)`.
 */
export function terrainNormal(terrain: TerrainData, x: number, z: number): Vec3Tuple {
  const eps = Math.min(0.25, terrain.spacing * 0.25);
  const hL = terrainHeight(terrain, x - eps, z);
  const hR = terrainHeight(terrain, x + eps, z);
  const hD = terrainHeight(terrain, x, z - eps);
  const hU = terrainHeight(terrain, x, z + eps);

  const nx = hL - hR;
  const ny = 2 * eps;
  const nz = hD - hU;
  const len = Math.hypot(nx, ny, nz);
  if (len === 0) return [0, 1, 0];
  return [nx / len, ny / len, nz / len];
}

/**
 * Intersects a ray `(start, direction)` with `terrain` up to `limit`, returning the hit distance
 * along `direction` or `Infinity` on miss.
 */
export function rayTerrain(
  terrain: TerrainData,
  start: Vec3Tuple,
  direction: Vec3Tuple,
  limit = Infinity,
): number {
  const heights = terrain.heights;
  let minY = Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < heights.length; i++) {
    const h = heights[i]!;
    if (h < minY) minY = h;
    if (h > maxY) maxY = h;
  }
  if (!Number.isFinite(minY)) return Infinity;

  let near = 0;
  let far = limit;

  const halfW = terrain.width * 0.5;
  const halfD = terrain.depth * 0.5;
  const boundsMin0 = -halfW;
  const boundsMax0 = halfW;
  const boundsMin1 = minY - 1;
  const boundsMax1 = maxY + 1;
  const boundsMin2 = -halfD;
  const boundsMax2 = halfD;

  // Clip against X slab
  if (direction[0] === 0) {
    if (start[0] < boundsMin0 || start[0] > boundsMax0) return Infinity;
  } else {
    const a = (boundsMin0 - start[0]) / direction[0];
    const b = (boundsMax0 - start[0]) / direction[0];
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
    if (near > far) return Infinity;
  }

  // Clip against Y slab
  if (direction[1] === 0) {
    if (start[1] < boundsMin1 || start[1] > boundsMax1) return Infinity;
  } else {
    const a = (boundsMin1 - start[1]) / direction[1];
    const b = (boundsMax1 - start[1]) / direction[1];
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
    if (near > far) return Infinity;
  }

  // Clip against Z slab
  if (direction[2] === 0) {
    if (start[2] < boundsMin2 || start[2] > boundsMax2) return Infinity;
  } else {
    const a = (boundsMin2 - start[2]) / direction[2];
    const b = (boundsMax2 - start[2]) / direction[2];
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
    if (near > far) return Infinity;
  }

  if (!Number.isFinite(far) || near > far) return Infinity;

  const ox = start[0];
  const oy = start[1];
  const oz = start[2];
  const dx = direction[0];
  const dy = direction[1];
  const dz = direction[2];

  const isBelow = (t: number): boolean =>
    oy + dy * t <= terrainHeight(terrain, ox + dx * t, oz + dz * t);

  if (isBelow(near)) return near;

  const step = Math.max(0.05, terrain.spacing * 0.2);
  let lo = near;
  while (lo < far) {
    const hi = Math.min(far, lo + step);
    if (!isBelow(hi)) {
      lo = hi;
      continue;
    }
    let a = lo;
    let b = hi;
    for (let iter = 0; iter < 12; iter++) {
      const mid = (a + b) * 0.5;
      if (isBelow(mid)) b = mid;
      else a = mid;
    }
    return b;
  }

  return Infinity;
}

/**
 * Generates an indexed triangulated mesh from `TerrainData` matching `terrainHeight`'s
 * exact diagonal split (`u + v <= 1`) with CCW upward-facing winding.
 */
export function buildTerrainMesh(terrain: TerrainData): TerrainMesh {
  const { width, depth, spacing, heights } = terrain;
  const cols = Math.round(width / spacing) + 1;
  const rows = Math.round(depth / spacing) + 1;
  const vertexCount = cols * rows;
  const quadCount = (cols - 1) * (rows - 1);
  const triangleCount = quadCount * 2;

  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  const indices = new Uint32Array(triangleCount * 3);

  const halfW = width * 0.5;
  const halfD = depth * 0.5;
  const invCols = cols > 1 ? 1 / (cols - 1) : 1;
  const invRows = rows > 1 ? 1 / (rows - 1) : 1;

  for (let r = 0; r < rows; r++) {
    const z = r * spacing - halfD;
    const v = r * invRows;
    for (let c = 0; c < cols; c++) {
      const idx = r * cols + c;
      const x = c * spacing - halfW;
      const y = heights[idx]!;

      const pOff = idx * 3;
      positions[pOff] = x;
      positions[pOff + 1] = y;
      positions[pOff + 2] = z;

      const uOff = idx * 2;
      uvs[uOff] = c * invCols;
      uvs[uOff + 1] = v;

      // Finite-difference normal over grid neighbors
      const cL = c > 0 ? c - 1 : 0;
      const cR = c < cols - 1 ? c + 1 : cols - 1;
      const rD = r > 0 ? r - 1 : 0;
      const rU = r < rows - 1 ? r + 1 : rows - 1;

      const dhdx = (heights[r * cols + cR]! - heights[r * cols + cL]!) / ((cR - cL) * spacing);
      const dhdz = (heights[rU * cols + c]! - heights[rD * cols + c]!) / ((rU - rD) * spacing);

      const nx = -dhdx;
      const ny = 1;
      const nz = -dhdz;
      const invLen = 1 / Math.hypot(nx, ny, nz);
      normals[pOff] = nx * invLen;
      normals[pOff + 1] = ny * invLen;
      normals[pOff + 2] = nz * invLen;
    }
  }

  let outIdx = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const i = r * cols + c;
      const iRight = i + 1;
      const iDown = i + cols;
      const iDiag = i + cols + 1;

      // Triangle 1: u + v <= 1 -> (0,0), (0,1), (1,0) (CCW viewed from +Y)
      indices[outIdx++] = i;
      indices[outIdx++] = iDown;
      indices[outIdx++] = iRight;

      // Triangle 2: u + v >= 1 -> (1,0), (0,1), (1,1) (CCW viewed from +Y)
      indices[outIdx++] = iRight;
      indices[outIdx++] = iDown;
      indices[outIdx++] = iDiag;
    }
  }

  return {
    positions,
    normals,
    uvs,
    indices,
    vertexCount,
    triangleCount,
  };
}

/**
 * Hybrid AO pipeline:
 * 1. Pure-TS static box AO atlas baker (`bakeStaticAoAtlas`) producing an `r8unorm` texture
 *    plus a `WorkerPool`-compatible binary job handler (`createAoBakerWorkerHandler`).
 * 2. Runtime `HybridAoPass` uploading the `r8unorm` atlas and selecting up to
 *    16 nearest capsules and 8 nearest moving boxes (doors / lifts) for WGSL analytic contact AO.
 */

import { clamp, type VecLike } from '@periberri/core';
import {
  GpuBufferUsage,
  GpuTextureUsage,
  type GpuBufferHandle,
  type GpuDevice,
  type GpuSamplerHandle,
  type GpuTextureHandle,
  type InlineWorkerHandler,
} from '@periberri/hal';
import type { RenderPass, RenderPassContext } from './graph.ts';

export const MAX_AO_CAPSULES = 16;
export const MAX_AO_BOXES = 8;
export const AO_BODY_REACH = 0.6;
export const AO_CAR_REACH = 1.6;
export const AO_CONTACT_STEPS = 3;
export const AO_CONTACT_STRENGTH = 0.6;

export interface AoBox {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  /** Bitmask of 6 faces (+X, -X, +Y, -Y, +Z, -Z); defaults to `0b111111`. */
  readonly faceMask?: number;
}

export interface AoCapsule {
  readonly ax: number;
  readonly ay: number;
  readonly az: number;
  readonly bx: number;
  readonly by: number;
  readonly bz: number;
  readonly radius: number;
}

export interface AoMovingBox {
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly reach: number;
}

export interface StaticAoBakeOptions {
  /**
   * Texels per meter (default `2`). Lowered until the faces fit the atlas, down to one texel per
   * `radius`; baking throws when they do not fit even then.
   */
  readonly density?: number;
  /** Maximum atlas width in texels (default `512`). */
  readonly width?: number;
  /** Maximum atlas height in texels (default `1024`). */
  readonly maxHeight?: number;
  /** Occlusion probe radius in meters (default `1.2`). */
  readonly radius?: number;
  /** Cosine-weighted hemisphere ray count per texel (default `16`). */
  readonly rays?: number;
  /** Maximum occlusion darkness factor `[0..1]` (default `1.0`). */
  readonly strength?: number;
  /** Lets a bake take over from the last one whatever no moved, added or removed box is near to. */
  readonly cache?: StaticAoCache;
}

/** What `bakeStaticAoAtlas` keeps for the next bake of an edited version of the same boxes. */
export class StaticAoCache {
  /** The settings of the last bake, besides the density, which shows in the size of the faces. */
  settings = '';
  /** The boxes of the last bake as `[min, max]` coordinates, by the same six numbers as text. */
  boxes: ReadonlyMap<string, Float32Array> = new Map();
  faces: ReadonlyMap<string, CachedAoFace> = new Map();
}

interface CachedAoFace {
  readonly width: number;
  readonly height: number;
  /** The light of each texel. `-1` marks a texel inside another box. */
  readonly sky: Float32Array;
  /** What went into the atlas, with the border of one texel around it. */
  readonly texels: Uint8Array;
}

export interface BakedStaticAoAtlas {
  readonly width: number;
  readonly height: number;
  readonly density: number;
  /** `r8unorm` texel buffer (`width * height` bytes, 255 = fully lit, 0 = fully occluded). */
  readonly data: Uint8Array;
  /** 4 ints per face `[x, y, w, h]` for each of `boxes.length * 6` faces. */
  readonly rects: Int32Array;
  /** Per-box-face corner UVs: `boxes.length * 6 * 4 * 2` floats for 24-vertex box geometry. */
  readonly faceUvs: Float32Array;
}

// ---------------------------------------------------------------------------
// Hemisphere Ray Table & Ray-Box Intersection
// ---------------------------------------------------------------------------

function buildHemisphere(directions: number): Float32Array {
  const out = new Float32Array(directions * 3);
  for (let k = 0; k < directions; k++) {
    let bits = k;
    let inverse = 0;
    for (let scale = 0.5; bits > 0; bits >>= 1, scale *= 0.5) {
      if (bits & 1) inverse += scale;
    }
    const along = (k + 0.5) / directions;
    const angle = 2 * Math.PI * (inverse + 0.1);
    const across = Math.sqrt(along);
    out[k * 3 + 0] = across * Math.cos(angle);
    out[k * 3 + 1] = across * Math.sin(angle);
    out[k * 3 + 2] = Math.sqrt(Math.max(0, 1 - along));
  }
  return out;
}

/**
 * Boxes picked out of the whole list, one array per coordinate, so that a loop over them reads every array at the plain
 * loop counter. A native build runs that many times faster than an index worked out from the counter.
 */
class PickedBoxes {
  count = 0;
  readonly minX: Float64Array;
  readonly minY: Float64Array;
  readonly minZ: Float64Array;
  readonly maxX: Float64Array;
  readonly maxY: Float64Array;
  readonly maxZ: Float64Array;

  constructor(capacity: number) {
    this.minX = new Float64Array(capacity);
    this.minY = new Float64Array(capacity);
    this.minZ = new Float64Array(capacity);
    this.maxX = new Float64Array(capacity);
    this.maxY = new Float64Array(capacity);
    this.maxZ = new Float64Array(capacity);
  }

  add(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number): void {
    const at = this.count++;
    this.minX[at] = minX;
    this.minY[at] = minY;
    this.minZ[at] = minZ;
    this.maxX[at] = maxX;
    this.maxY[at] = maxY;
    this.maxZ[at] = maxZ;
  }
}

/**
 * Fills `reached` with the boxes of `from` closer than `radius` to the point.
 * Returns false when the point is inside one of them.
 */
function pickReachable(from: PickedBoxes, reached: PickedBoxes, px: number, py: number, pz: number, radius: number): boolean {
  const { count, minX, minY, minZ, maxX, maxY, maxZ } = from;
  const limit = radius * radius;
  reached.count = 0;
  for (let k = 0; k < count; k++) {
    const x0 = minX[k]!;
    const x1 = maxX[k]!;
    const dx = px < x0 ? x0 - px : px > x1 ? px - x1 : 0;
    if (dx >= radius) continue;
    const y0 = minY[k]!;
    const y1 = maxY[k]!;
    const dy = py < y0 ? y0 - py : py > y1 ? py - y1 : 0;
    if (dy >= radius) continue;
    const z0 = minZ[k]!;
    const z1 = maxZ[k]!;
    const dz = pz < z0 ? z0 - pz : pz > z1 ? pz - z1 : 0;
    if (dx * dx + dy * dy + dz * dz >= limit) continue;
    if (px > x0 && px < x1 && py > y0 && py < y1 && pz > z0 && pz < z1) return false;
    reached.add(x0, y0, z0, x1, y1, z1);
  }
  return true;
}

/** Distance along a ray, given by the inverse of its direction, to the nearest of `boxes`, or `radius` with none closer. */
function nearestHit(
  boxes: PickedBoxes,
  ox: number,
  oy: number,
  oz: number,
  invX: number,
  invY: number,
  invZ: number,
  radius: number,
): number {
  const { count, minX, minY, minZ, maxX, maxY, maxZ } = boxes;
  let hit = radius;
  for (let k = 0; k < count; k++) {
    const ax = (minX[k]! - ox) * invX;
    const bx = (maxX[k]! - ox) * invX;
    let near = ax < bx ? ax : bx;
    let far = ax < bx ? bx : ax;
    if (near < 0) near = 0;
    if (far > hit) far = hit;
    if (near > far) continue;

    const ay = (minY[k]! - oy) * invY;
    const by = (maxY[k]! - oy) * invY;
    const nearY = ay < by ? ay : by;
    const farY = ay < by ? by : ay;
    if (nearY > near) near = nearY;
    if (farY < far) far = farY;
    if (near > far) continue;

    const az = (minZ[k]! - oz) * invZ;
    const bz = (maxZ[k]! - oz) * invZ;
    const nearZ = az < bz ? az : bz;
    const farZ = az < bz ? bz : az;
    if (nearZ > near) near = nearZ;
    if (farZ < far) far = farZ;
    if (near > far) continue;

    if (far > 1e-5 && near < hit) hit = near;
  }
  return hit;
}

/** Edge length in meters of the columns `groupByColumn` sorts boxes into. */
const COLUMN_SIZE = 8;

/**
 * Sorts boxes, given as six numbers each, into columns of the ground plane. The returned function calls `visit` once
 * for every box in the columns that a range of X and Z touches.
 */
function groupByColumn(
  flat: Float32Array,
): (minX: number, minZ: number, maxX: number, maxZ: number, visit: (box: number) => void) => void {
  const columns = new Map<string, number[]>();
  const eachColumn = (minX: number, minZ: number, maxX: number, maxZ: number, visit: (key: string) => void): void => {
    for (let x = Math.floor(minX / COLUMN_SIZE); x <= Math.floor(maxX / COLUMN_SIZE); x++) {
      for (let z = Math.floor(minZ / COLUMN_SIZE); z <= Math.floor(maxZ / COLUMN_SIZE); z++) visit(`${x}/${z}`);
    }
  };
  const count = flat.length / 6;
  for (let i = 0; i < count; i++) {
    const b = i * 6;
    eachColumn(flat[b]!, flat[b + 2]!, flat[b + 3]!, flat[b + 5]!, (key) => {
      const column = columns.get(key);
      if (column) column.push(i);
      else columns.set(key, [i]);
    });
  }
  const visitedIn = new Uint32Array(count);
  let round = 0;
  return (minX, minZ, maxX, maxZ, visit) => {
    round += 1;
    eachColumn(minX, minZ, maxX, maxZ, (key) => {
      for (const i of columns.get(key) ?? []) {
        if (visitedIn[i] === round) continue;
        visitedIn[i] = round;
        visit(i);
      }
    });
  };
}

/**
 * Pure-TS Static Box AO Atlas Baker producing an `r8unorm` texture + UV mapping.
 * Deterministic and self-contained so it runs synchronously or inside `@periberri/hal`'s `WorkerPool`.
 */
export function bakeStaticAoAtlas(
  boxes: readonly AoBox[],
  options?: StaticAoBakeOptions,
): BakedStaticAoAtlas {
  const width = Math.max(16, options?.width ?? 512);
  const maxHeight = Math.max(16, options?.maxHeight ?? 1024);
  const initialDensity = options?.density ?? 2;
  const radius = options?.radius ?? 1.2;
  const rays = Math.max(4, options?.rays ?? 16);
  const strength = options?.strength ?? 1.0;

  const boxCount = boxes.length;
  const totalFaces = boxCount * 6;
  const flat = new Float32Array(boxCount * 6);
  const masks = new Uint8Array(boxCount);

  for (let i = 0; i < boxCount; i++) {
    const bx = boxes[i]!;
    flat[i * 6 + 0] = bx.min[0];
    flat[i * 6 + 1] = bx.min[1];
    flat[i * 6 + 2] = bx.min[2];
    flat[i * 6 + 3] = bx.max[0];
    flat[i * 6 + 4] = bx.max[1];
    flat[i * 6 + 5] = bx.max[2];
    masks[i] = bx.faceMask ?? 0b111111;
  }

  interface FaceInfo {
    readonly faceIndex: number;
    readonly boxIndex: number;
    readonly axis: number;
    readonly sign: number;
    readonly u: number;
    readonly v: number;
    readonly plane: number;
    readonly across: number;
    readonly up: number;
    readonly blockers: number[];
  }

  const shadedFaces: FaceInfo[] = [];
  const visitBoxesIn = groupByColumn(flat);
  for (let faceIndex = 0; faceIndex < totalFaces; faceIndex++) {
    const boxIndex = Math.floor(faceIndex / 6);
    const localFace = faceIndex % 6;
    if ((masks[boxIndex]! & (1 << localFace)) === 0) continue;

    const axis = localFace >> 1;
    const sign = (localFace & 1) !== 0 ? -1 : 1;
    const u = (axis + 1) % 3;
    const v = (axis + 2) % 3;
    const b = boxIndex * 6;
    const plane = sign > 0 ? flat[b + 3 + axis]! : flat[b + axis]!;
    const across = flat[b + 3 + u]! - flat[b + u]!;
    const up = flat[b + 3 + v]! - flat[b + v]!;
    if (across <= 1e-5 || up <= 1e-5) continue;

    // Collect candidate blockers within `radius` in front of this face
    const rMin = [flat[b + 0]! - radius, flat[b + 1]! - radius, flat[b + 2]! - radius];
    const rMax = [flat[b + 3]! + radius, flat[b + 4]! + radius, flat[b + 5]! + radius];
    rMin[axis] = sign > 0 ? plane : plane - radius;
    rMax[axis] = sign > 0 ? plane + radius : plane;

    const blockers: number[] = [];
    visitBoxesIn(rMin[0]!, rMin[2]!, rMax[0]!, rMax[2]!, (other) => {
      if (other === boxIndex) return;
      const ob = other * 6;
      if (
        flat[ob + 0]! > rMax[0]! ||
        flat[ob + 3]! < rMin[0]! ||
        flat[ob + 1]! > rMax[1]! ||
        flat[ob + 4]! < rMin[1]! ||
        flat[ob + 2]! > rMax[2]! ||
        flat[ob + 5]! < rMin[2]!
      ) {
        return;
      }
      const inFront =
        sign > 0 ? flat[ob + 3 + axis]! > plane + 1e-4 : flat[ob + axis]! < plane - 1e-4;
      if (inFront) blockers.push(other);
    });

    if (blockers.length > 0) {
      shadedFaces.push({ faceIndex, boxIndex, axis, sign, u, v, plane, across, up, blockers });
    }
  }

  // Shelf-pack faces, reducing density if height exceeds `maxHeight`
  let density = initialDensity;
  let rects = new Int32Array(totalFaces * 4);
  let height = 2;

  for (;;) {
    // Texels wider than the probe radius see only the dark seams of a face and turn all of it black
    if (density * radius < 1) {
      throw new Error(
        `The ${shadedFaces.length} faces do not fit a ${width}x${maxHeight} AO atlas. Raise \`width\` or \`maxHeight\`.`,
      );
    }
    rects = new Int32Array(totalFaces * 4);
    const sized = shadedFaces
      .map((f) => ({
        face: f,
        w: Math.max(2, Math.ceil(f.across * density) + 1),
        h: Math.max(2, Math.ceil(f.up * density) + 1),
      }))
      .sort((a, b) => b.h - a.h);

    let x = 2;
    let y = 0;
    let shelf = 2;
    let fits = true;
    for (let i = 0; i < sized.length; i++) {
      const item = sized[i]!;
      if (item.w + 2 > width) {
        fits = false;
        break;
      }
      if (x + item.w + 2 > width) {
        y += shelf;
        x = 0;
        shelf = 0;
      }
      rects[item.face.faceIndex * 4 + 0] = x;
      rects[item.face.faceIndex * 4 + 1] = y;
      rects[item.face.faceIndex * 4 + 2] = item.w;
      rects[item.face.faceIndex * 4 + 3] = item.h;
      x += item.w + 2;
      shelf = Math.max(shelf, item.h + 2);
    }
    height = Math.max(2, y + shelf);
    if (fits && height <= maxHeight) break;
    density *= 0.8;
  }

  const data = new Uint8Array(width * height).fill(255);
  const hemisphere = buildHemisphere(rays);

  const { cache } = options ?? {};
  const settings = `${radius}/${rays}/${strength}`;
  const reusable = cache?.settings === settings ? cache : undefined;
  const boxKeys = cache ? Array.from({ length: boxCount }, (_, i) => flat.subarray(i * 6, i * 6 + 6).join()) : [];
  const boxByKey = new Map(boxKeys.map((key, i) => [key, flat.subarray(i * 6, i * 6 + 6)]));
  const bakedFaces = new Map<string, CachedAoFace>();
  /** Every box that is only in one of the two bakes. */
  const changedBoxes = reusable
    ? [
        ...[...reusable.boxes].filter(([key]) => !boxByKey.has(key)),
        ...[...boxByKey].filter(([key]) => !reusable.boxes.has(key)),
      ].map(([, box]) => box)
    : [];
  const LIFT = 0.01;
  const pt = [0, 0, 0];
  const dir = [0, 0, 0];
  /** The inverse directions of the rays of the face being baked. */
  const invX = new Float64Array(rays);
  const invY = new Float64Array(rays);
  const invZ = new Float64Array(rays);
  const rowBlockers = new PickedBoxes(boxCount);
  const reachable = new PickedBoxes(boxCount);

  for (let fIdx = 0; fIdx < shadedFaces.length; fIdx++) {
    const face = shadedFaces[fIdx]!;
    const rOff = face.faceIndex * 4;
    const rx = rects[rOff + 0]!;
    const ry = rects[rOff + 1]!;
    const rw = rects[rOff + 2]!;
    const rh = rects[rOff + 3]!;
    if (rw === 0 || rh === 0) continue;

    const b = face.boxIndex * 6;
    const uMin = flat[b + face.u]!;
    const vMin = flat[b + face.v]!;
    const faceKey = `${boxKeys[face.boxIndex]}/${face.faceIndex % 6}`;
    const last = reusable?.faces.get(faceKey);
    const known = last?.width === rw && last.height === rh ? last : undefined;
    /** The changed boxes that reach the plane of this face, when the rest of it is known. */
    const nearChanges = changedBoxes.filter(
      (box) =>
        box[face.axis]! <= face.plane + radius + LIFT &&
        box[3 + face.axis]! >= face.plane - radius - LIFT &&
        box[face.u]! <= uMin + face.across + radius &&
        box[3 + face.u]! >= uMin - radius &&
        box[face.v]! <= vMin + face.up + radius &&
        box[3 + face.v]! >= vMin - radius,
    );
    const writeTexels = (texels: Uint8Array): void => {
      for (let j = 0; j < rh + 2; j++) data.set(texels.subarray(j * (rw + 2), (j + 1) * (rw + 2)), (ry + j) * width + rx);
    };
    if (known && nearChanges.length === 0) {
      writeTexels(known.texels);
      bakedFaces.set(faceKey, known);
      continue;
    }
    const sky = known ? known.sky.slice() : new Float32Array(rw * rh);
    let buried = known !== undefined;
    for (let r = 0; r < rays; r++) {
      dir[face.u] = hemisphere[r * 3 + 0]!;
      dir[face.v] = hemisphere[r * 3 + 1]!;
      dir[face.axis] = face.sign * hemisphere[r * 3 + 2]!;
      invX[r] = 1 / (Math.abs(dir[0]!) > 1e-8 ? dir[0]! : 1e-8);
      invY[r] = 1 / (Math.abs(dir[1]!) > 1e-8 ? dir[1]! : 1e-8);
      invZ[r] = 1 / (Math.abs(dir[2]!) > 1e-8 ? dir[2]! : 1e-8);
    }

    for (let j = 0; j < rh; j++) {
      const tv = j / (rh - 1);
      pt[face.v] = vMin + tv * face.up;
      const rowChanges = nearChanges.filter(
        (box) => box[face.v]! <= pt[face.v]! + radius && box[3 + face.v]! >= pt[face.v]! - radius,
      );
      if (known && rowChanges.length === 0) continue;
      // Large faces touch thousands of boxes, so each row looks only at those its probes can reach
      rowBlockers.count = 0;
      for (const blk of face.blockers) {
        const o = blk * 6;
        if (flat[o + face.v]! > pt[face.v]! + radius || flat[o + 3 + face.v]! < pt[face.v]! - radius) continue;
        rowBlockers.add(flat[o]!, flat[o + 1]!, flat[o + 2]!, flat[o + 3]!, flat[o + 4]!, flat[o + 5]!);
      }
      for (let i = 0; i < rw; i++) {
        const tu = i / (rw - 1);
        pt[face.axis] = face.plane + face.sign * LIFT;
        pt[face.u] = uMin + tu * face.across;
        if (known && !rowChanges.some((box) => box[face.u]! <= pt[face.u]! + radius && box[3 + face.u]! >= pt[face.u]! - radius)) {
          continue;
        }
        const px = pt[0]!;
        const py = pt[1]!;
        const pz = pt[2]!;

        if (!pickReachable(rowBlockers, reachable, px, py, pz, radius)) {
          sky[j * rw + i] = -1;
          buried = true;
        } else if (reachable.count === 0) {
          sky[j * rw + i] = 1;
        } else {
          let blocked = 0;
          for (let r = 0; r < rays; r++) {
            blocked += 1 - nearestHit(reachable, px, py, pz, invX[r]!, invY[r]!, invZ[r]!, radius) / radius;
          }
          sky[j * rw + i] = Math.max(0, 1 - (strength * blocked) / rays);
        }
      }
    }

    const bakedSky = cache ? sky.slice() : sky;

    // Neighbor-fill buried texels so linear sampling never bleeds dark artifacts along box seams
    for (let round = 0; buried && round < 6; round++) {
      const prev = sky.slice();
      let remaining = 0;
      for (let j = 0; j < rh; j++) {
        for (let i = 0; i < rw; i++) {
          if (prev[j * rw + i]! >= 0) continue;
          let sum = 0;
          let cnt = 0;
          if (i > 0 && prev[j * rw + i - 1]! >= 0) {
            sum += prev[j * rw + i - 1]!;
            cnt++;
          }
          if (i + 1 < rw && prev[j * rw + i + 1]! >= 0) {
            sum += prev[j * rw + i + 1]!;
            cnt++;
          }
          if (j > 0 && prev[(j - 1) * rw + i]! >= 0) {
            sum += prev[(j - 1) * rw + i]!;
            cnt++;
          }
          if (j + 1 < rh && prev[(j + 1) * rw + i]! >= 0) {
            sum += prev[(j + 1) * rw + i]!;
            cnt++;
          }
          if (cnt > 0) sky[j * rw + i] = sum / cnt;
          else remaining++;
        }
      }
      if (remaining === 0) break;
    }
    if (buried) {
      for (let n = 0; n < sky.length; n++) {
        if (sky[n]! < 0) sky[n] = 1;
      }
    }

    // Write face texels + 1-texel clamped border into atlas
    const texels = new Uint8Array((rw + 2) * (rh + 2));
    for (let j = -1; j <= rh; j++) {
      const sj = Math.min(Math.max(j, 0), rh - 1);
      for (let i = -1; i <= rw; i++) {
        const si = Math.min(Math.max(i, 0), rw - 1);
        texels[(j + 1) * (rw + 2) + i + 1] = Math.round(clamp(sky[sj * rw + si]!, 0, 1) * 255);
      }
    }
    writeTexels(texels);
    if (cache) bakedFaces.set(faceKey, { width: rw, height: rh, sky: bakedSky, texels });
  }

  if (cache) Object.assign(cache, { settings, boxes: boxByKey, faces: bakedFaces });

  // Generate 4 corner UVs per face for standard 24-vertex box meshes
  const faceUvs = new Float32Array(totalFaces * 8);
  for (let faceIndex = 0; faceIndex < totalFaces; faceIndex++) {
    const rOff = faceIndex * 4;
    const rx = rects[rOff + 0]!;
    const ry = rects[rOff + 1]!;
    const rw = rects[rOff + 2]!;
    const rh = rects[rOff + 3]!;
    const outOff = faceIndex * 8;
    if (rw === 0 || rh === 0) {
      // Sample the clear white corner texel (0.5 / width, 0.5 / height)
      const uClear = 0.5 / width;
      const vClear = 0.5 / height;
      for (let c = 0; c < 4; c++) {
        faceUvs[outOff + c * 2 + 0] = uClear;
        faceUvs[outOff + c * 2 + 1] = vClear;
      }
    } else {
      const u0 = (rx + 1.5) / width;
      const u1 = (rx + 1.5 + (rw - 1)) / width;
      const v0 = (ry + 1.5) / height;
      const v1 = (ry + 1.5 + (rh - 1)) / height;
      faceUvs[outOff + 0] = u0;
      faceUvs[outOff + 1] = v0;
      faceUvs[outOff + 2] = u1;
      faceUvs[outOff + 3] = v0;
      faceUvs[outOff + 4] = u0;
      faceUvs[outOff + 5] = v1;
      faceUvs[outOff + 6] = u1;
      faceUvs[outOff + 7] = v1;
    }
  }

  return { width, height, density, data, rects, faceUvs };
}

// ---------------------------------------------------------------------------
// WorkerPool binary serialization for off-thread static AO baking
// ---------------------------------------------------------------------------

/** Encodes a static AO bake job into `target` ArrayBuffer for `WorkerPool.submit`. */
export function encodeAoBakeJob(
  target: ArrayBuffer,
  boxes: readonly AoBox[],
  options?: StaticAoBakeOptions,
): number {
  const view = new DataView(target);
  const density = options?.density ?? 2;
  const width = options?.width ?? 256;
  const maxHeight = options?.maxHeight ?? 512;
  const rays = options?.rays ?? 16;
  view.setUint32(0, boxes.length, true);
  view.setFloat32(4, density, true);
  view.setUint32(8, width, true);
  view.setUint32(12, maxHeight, true);
  view.setUint32(16, rays, true);
  let off = 20;
  for (let i = 0; i < boxes.length; i++) {
    const b = boxes[i]!;
    view.setFloat32(off + 0, b.min[0], true);
    view.setFloat32(off + 4, b.min[1], true);
    view.setFloat32(off + 8, b.min[2], true);
    view.setFloat32(off + 12, b.max[0], true);
    view.setFloat32(off + 16, b.max[1], true);
    view.setFloat32(off + 20, b.max[2], true);
    view.setUint32(off + 24, b.faceMask ?? 0b111111, true);
    off += 28;
  }
  return off;
}

/** Decodes a static AO bake result written by `createAoBakerWorkerHandler()`. */
export function decodeAoBakeResult(
  buffer: ArrayBuffer,
): { width: number; height: number; density: number; data: Uint8Array } {
  const view = new DataView(buffer);
  const width = view.getUint32(0, true);
  const height = view.getUint32(4, true);
  const density = view.getFloat32(8, true);
  const data = new Uint8Array(buffer, 12, width * height).slice();
  return { width, height, density, data };
}

/** Creates an `InlineWorkerHandler` compatible with `@periberri/hal`'s `WorkerPool`. */
export function createAoBakerWorkerHandler(): InlineWorkerHandler {
  return (input: Uint8Array, output: Uint8Array): number => {
    const inView = new DataView(input.buffer, input.byteOffset, input.byteLength);
    const boxCount = inView.getUint32(0, true);
    const density = inView.getFloat32(4, true);
    const width = inView.getUint32(8, true);
    const maxHeight = inView.getUint32(12, true);
    const rays = inView.getUint32(16, true);
    const boxes: AoBox[] = new Array(boxCount);
    let off = 20;
    for (let i = 0; i < boxCount; i++) {
      boxes[i] = {
        min: [inView.getFloat32(off, true), inView.getFloat32(off + 4, true), inView.getFloat32(off + 8, true)],
        max: [
          inView.getFloat32(off + 12, true),
          inView.getFloat32(off + 16, true),
          inView.getFloat32(off + 20, true),
        ],
        faceMask: inView.getUint32(off + 24, true),
      };
      off += 28;
    }

    const baked = bakeStaticAoAtlas(boxes, { density, width, maxHeight, rays });
    const outView = new DataView(output.buffer, output.byteOffset, output.byteLength);
    outView.setUint32(0, baked.width, true);
    outView.setUint32(4, baked.height, true);
    outView.setFloat32(8, baked.density, true);
    output.set(baked.data, 12);
    return 12 + baked.data.byteLength;
  };
}

// ---------------------------------------------------------------------------
// Analytic Contact Occlusion (CPU mirror of `HYBRID_AO_WGSL`)
// ---------------------------------------------------------------------------

function capsuleDistanceCpu(p: VecLike, c: AoCapsule): number {
  const pax = p[0]! - c.ax;
  const pay = p[1]! - c.ay;
  const paz = p[2]! - c.az;
  const bax = c.bx - c.ax;
  const bay = c.by - c.ay;
  const baz = c.bz - c.az;
  const denom = Math.max(bax * bax + bay * bay + baz * baz, 1e-6);
  const h = clamp((pax * bax + pay * bay + paz * baz) / denom, 0, 1);
  return Math.hypot(pax - bax * h, pay - bay * h, paz - baz * h) - c.radius;
}

function boxDistanceCpu(p: VecLike, low: readonly [number, number, number], high: readonly [number, number, number]): number {
  const cx = (low[0] + high[0]) * 0.5;
  const cy = (low[1] + high[1]) * 0.5;
  const cz = (low[2] + high[2]) * 0.5;
  const ex = (high[0] - low[0]) * 0.5;
  const ey = (high[1] - low[1]) * 0.5;
  const ez = (high[2] - low[2]) * 0.5;
  const qx = Math.abs(p[0]! - cx) - ex;
  const qy = Math.abs(p[1]! - cy) - ey;
  const qz = Math.abs(p[2]! - cz) - ez;
  return (
    Math.hypot(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) +
    Math.min(Math.max(qx, Math.max(qy, qz)), 0)
  );
}

/** CPU mirror of `aoContact()` in `HYBRID_AO_WGSL` (returns light multiplier in `[0..1]`). */
export function evaluateAnalyticContactAo(
  point: VecLike,
  normal: VecLike,
  capsules: readonly AoCapsule[],
  boxes: readonly AoMovingBox[],
): number {
  let light = 1;
  const q = [0, 0, 0];

  const capLimit = Math.min(MAX_AO_CAPSULES, capsules.length);
  for (let i = 0; i < capLimit; i++) {
    const c = capsules[i]!;
    if (capsuleDistanceCpu(point, c) > AO_BODY_REACH * 2) continue;
    let occlusion = 0;
    for (let k = 1; k <= AO_CONTACT_STEPS; k++) {
      const h = (AO_BODY_REACH * k) / AO_CONTACT_STEPS;
      q[0] = point[0]! + normal[0]! * h;
      q[1] = point[1]! + normal[1]! * h;
      q[2] = point[2]! + normal[2]! * h;
      occlusion += clamp((h - capsuleDistanceCpu(q, c)) / h, 0, 1);
    }
    light *= 1 - (AO_CONTACT_STRENGTH * occlusion) / AO_CONTACT_STEPS;
  }

  const boxLimit = Math.min(MAX_AO_BOXES, boxes.length);
  for (let i = 0; i < boxLimit; i++) {
    const b = boxes[i]!;
    if (boxDistanceCpu(point, b.min, b.max) > b.reach * 2) continue;
    let occlusion = 0;
    for (let k = 1; k <= AO_CONTACT_STEPS; k++) {
      const h = (b.reach * k) / AO_CONTACT_STEPS;
      q[0] = point[0]! + normal[0]! * h;
      q[1] = point[1]! + normal[1]! * h;
      q[2] = point[2]! + normal[2]! * h;
      occlusion += clamp((h - boxDistanceCpu(q, b.min, b.max)) / h, 0, 1);
    }
    light *= 1 - (AO_CONTACT_STRENGTH * occlusion) / AO_CONTACT_STEPS;
  }

  return light;
}

// ---------------------------------------------------------------------------
// HybridAoPass (GPU uniform & r8unorm atlas manager)
// ---------------------------------------------------------------------------

/** Byte size of `HybridAoUniforms` in WGSL: vec4<u32> + (16 + 16 + 8 + 8) * vec4<f32> = 49 * 16 = 784 bytes. */
export const HYBRID_AO_UNIFORM_BYTES = (1 + MAX_AO_CAPSULES * 2 + MAX_AO_BOXES * 2) * 16;

/** Encodes occluders into the `HybridAoUniforms` WGSL struct. Occluders past the maximum counts are ignored. */
export function writeHybridAoUniforms(
  target: ArrayBuffer,
  capsules: readonly AoCapsule[],
  boxes: readonly AoMovingBox[],
): void {
  const counts = new Uint32Array(target, 0, 4);
  const f32 = new Float32Array(target);
  const capCount = Math.min(MAX_AO_CAPSULES, capsules.length);
  const boxCount = Math.min(MAX_AO_BOXES, boxes.length);
  counts[0] = capCount;
  counts[1] = boxCount;

  const capABase = 4; // after counts vec4<u32>
  const capBBase = capABase + MAX_AO_CAPSULES * 4;
  const boxMinBase = capBBase + MAX_AO_CAPSULES * 4;
  const boxMaxBase = boxMinBase + MAX_AO_BOXES * 4;

  for (let i = 0; i < capCount; i++) {
    const c = capsules[i]!;
    const oA = capABase + i * 4;
    f32[oA] = c.ax;
    f32[oA + 1] = c.ay;
    f32[oA + 2] = c.az;
    f32[oA + 3] = c.radius;
    const oB = capBBase + i * 4;
    f32[oB] = c.bx;
    f32[oB + 1] = c.by;
    f32[oB + 2] = c.bz;
  }

  for (let i = 0; i < boxCount; i++) {
    const b = boxes[i]!;
    const oMin = boxMinBase + i * 4;
    f32[oMin] = b.min[0];
    f32[oMin + 1] = b.min[1];
    f32[oMin + 2] = b.min[2];
    f32[oMin + 3] = b.reach;
    const oMax = boxMaxBase + i * 4;
    f32[oMax] = b.max[0];
    f32[oMax + 1] = b.max[1];
    f32[oMax + 2] = b.max[2];
  }
}

export class HybridAoPass implements RenderPass {
  readonly name: string;
  enabled = true;
  order: number;

  private readonly uniformBytes = new ArrayBuffer(HYBRID_AO_UNIFORM_BYTES);

  private uniformBuffer: GpuBufferHandle | null = null;
  private atlasTexture: GpuTextureHandle | null = null;
  private atlasSampler: GpuSamplerHandle | null = null;
  private pendingAtlas: BakedStaticAoAtlas | null = null;

  private eyeX = 0;
  private eyeY = 0;
  private eyeZ = 0;
  private capsules: readonly AoCapsule[] = [];
  private movingBoxes: readonly AoMovingBox[] = [];

  lastCapsuleCount = 0;
  lastBoxCount = 0;

  constructor(name = 'hybrid-ao', order = 10) {
    this.name = name;
    this.order = order;
  }

  get aoUniformBuffer(): GpuBufferHandle | null {
    return this.uniformBuffer;
  }

  get aoAtlasTexture(): GpuTextureHandle | null {
    return this.atlasTexture;
  }

  get aoAtlasSampler(): GpuSamplerHandle | null {
    return this.atlasSampler;
  }

  setStaticAtlas(atlas: BakedStaticAoAtlas): void {
    this.pendingAtlas = atlas;
  }

  setContactOccluders(
    eye: VecLike,
    capsules: readonly AoCapsule[],
    movingBoxes: readonly AoMovingBox[],
  ): void {
    this.eyeX = eye[0]!;
    this.eyeY = eye[1]!;
    this.eyeZ = eye[2]!;
    this.capsules = capsules;
    this.movingBoxes = movingBoxes;
  }

  setup(gpu: GpuDevice): void {
    this.uniformBuffer = gpu.createBuffer({
      label: `${this.name}:uniforms`,
      size: HYBRID_AO_UNIFORM_BYTES,
      usage: GpuBufferUsage.UNIFORM | GpuBufferUsage.COPY_DST,
    });
    this.atlasSampler = gpu.createSampler({
      label: `${this.name}:sampler`,
      magFilter: 'linear',
      minFilter: 'linear',
    });
    // Default 1x1 white r8unorm texture until a baked atlas is supplied
    this.atlasTexture = gpu.createTexture({
      label: `${this.name}:default-atlas`,
      width: 1,
      height: 1,
      format: 'r8unorm',
      usage: GpuTextureUsage.TEXTURE_BINDING | GpuTextureUsage.COPY_DST,
    });
    gpu.writeTexture(this.atlasTexture, new Uint8Array([255]), 1, 1);
  }

  execute(ctx: RenderPassContext): void {
    const { gpu } = ctx;

    if (this.pendingAtlas !== null) {
      if (this.atlasTexture !== null) gpu.destroyTexture(this.atlasTexture);
      this.atlasTexture = gpu.createTexture({
        label: `${this.name}:baked-atlas`,
        width: this.pendingAtlas.width,
        height: this.pendingAtlas.height,
        format: 'r8unorm',
        usage: GpuTextureUsage.TEXTURE_BINDING | GpuTextureUsage.COPY_DST,
      });
      gpu.writeTexture(
        this.atlasTexture,
        this.pendingAtlas.data,
        this.pendingAtlas.width,
        this.pendingAtlas.height,
      );
      this.pendingAtlas = null;
    }

    // Select up to 16 nearest capsules and 8 nearest moving boxes relative to camera eye
    const capDist = (c: AoCapsule): number => {
      const dx = c.ax - this.eyeX;
      const dy = c.ay - this.eyeY;
      const dz = c.az - this.eyeZ;
      return dx * dx + dy * dy + dz * dz;
    };
    const nearestCaps =
      this.capsules.length > MAX_AO_CAPSULES
        ? this.capsules.slice().sort((a, b) => capDist(a) - capDist(b))
        : this.capsules;

    const boxDist = (b: AoMovingBox): number => {
      const dx = (b.min[0] + b.max[0]) * 0.5 - this.eyeX;
      const dy = (b.min[1] + b.max[1]) * 0.5 - this.eyeY;
      const dz = (b.min[2] + b.max[2]) * 0.5 - this.eyeZ;
      return dx * dx + dy * dy + dz * dz;
    };
    const nearestBoxes =
      this.movingBoxes.length > MAX_AO_BOXES
        ? this.movingBoxes.slice().sort((a, b) => boxDist(a) - boxDist(b))
        : this.movingBoxes;

    const capCount = Math.min(MAX_AO_CAPSULES, nearestCaps.length);
    const boxCount = Math.min(MAX_AO_BOXES, nearestBoxes.length);
    this.lastCapsuleCount = capCount;
    this.lastBoxCount = boxCount;

    writeHybridAoUniforms(this.uniformBytes, nearestCaps, nearestBoxes);
    gpu.writeBuffer(this.uniformBuffer!, this.uniformBytes);
  }

  destroy(gpu: GpuDevice): void {
    if (this.uniformBuffer !== null) gpu.destroyBuffer(this.uniformBuffer);
    if (this.atlasTexture !== null) gpu.destroyTexture(this.atlasTexture);
    if (this.atlasSampler !== null) gpu.destroySampler(this.atlasSampler);
  }
}

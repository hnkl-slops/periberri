/**
 * Axis-aligned bounding boxes, ray-box intersection,
 * and stamp-based uniform grid spatial index (`BoxIndex`).
 */

import type { VecLike } from './math.ts';

/** Upright 3D axis-aligned bounding box. */
export interface Box {
  readonly min: VecLike;
  readonly max: VecLike;
  readonly tag?: number;
  readonly entityId?: number;
}

/**
 * Scalar zero-allocation ray-AABB intersection distance, or `Infinity` on miss.
 */
export function rayBoxRaw(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  minX: number,
  minY: number,
  minZ: number,
  maxX: number,
  maxY: number,
  maxZ: number,
): number {
  let near = 0;
  let far = Infinity;

  if (dx === 0) {
    if (ox < minX || ox > maxX) return Infinity;
  } else {
    const a = (minX - ox) / dx;
    const b = (maxX - ox) / dx;
    if (a < b) {
      if (a > near) near = a;
      if (b < far) far = b;
    } else {
      if (b > near) near = b;
      if (a < far) far = a;
    }
    if (near > far) return Infinity;
  }

  if (dy === 0) {
    if (oy < minY || oy > maxY) return Infinity;
  } else {
    const a = (minY - oy) / dy;
    const b = (maxY - oy) / dy;
    if (a < b) {
      if (a > near) near = a;
      if (b < far) far = b;
    } else {
      if (b > near) near = b;
      if (a < far) far = a;
    }
    if (near > far) return Infinity;
  }

  if (dz === 0) {
    if (oz < minZ || oz > maxZ) return Infinity;
  } else {
    const a = (minZ - oz) / dz;
    const b = (maxZ - oz) / dz;
    if (a < b) {
      if (a > near) near = a;
      if (b < far) far = b;
    } else {
      if (b > near) near = b;
      if (a < far) far = a;
    }
    if (near > far) return Infinity;
  }

  return near;
}

/** Distance along the ray to `box`, or `Infinity` on a miss. Zero allocations. */
export function rayBox(origin: VecLike, dir: VecLike, box: Box): number {
  return rayBoxRaw(
    origin[0]!,
    origin[1]!,
    origin[2]!,
    dir[0]!,
    dir[1]!,
    dir[2]!,
    box.min[0]!,
    box.min[1]!,
    box.min[2]!,
    box.max[0]!,
    box.max[1]!,
    box.max[2]!,
  );
}

/** Zero-allocation in-place ascending sort of `arr[0..count)` (insertion sort for small n, heapsort fallback). */
function sortInt32Range(arr: Int32Array, count: number): void {
  if (count <= 1) return;
  if (count <= 32) {
    for (let i = 1; i < count; i++) {
      const key = arr[i]!;
      let j = i - 1;
      while (j >= 0 && arr[j]! > key) {
        arr[j + 1] = arr[j]!;
        j--;
      }
      arr[j + 1] = key;
    }
    return;
  }
  // In-place heapsort (zero stack/heap allocations)
  for (let start = (count >> 1) - 1; start >= 0; start--) {
    siftDown(arr, start, count);
  }
  for (let end = count - 1; end > 0; end--) {
    const tmp = arr[0]!;
    arr[0] = arr[end]!;
    arr[end] = tmp;
    siftDown(arr, 0, end);
  }
}

function siftDown(arr: Int32Array, root: number, end: number): void {
  let r = root;
  for (;;) {
    const left = (r << 1) + 1;
    if (left >= end) return;
    let swap = r;
    if (arr[swap]! < arr[left]!) swap = left;
    const right = left + 1;
    if (right < end && arr[swap]! < arr[right]!) swap = right;
    if (swap === r) return;
    const tmp = arr[r]!;
    arr[r] = arr[swap]!;
    arr[swap] = tmp;
    r = swap;
  }
}

/**
 * Stamp-based zero-allocation 2D/3D spatial hash index over upright `Box` geometry.
 *
 * - Queries deduplicate multi-cell boxes via a monotonically increasing `Uint32Array` stamp.
 * - Preserves input box ordering in `found[0..count)`.
 * - Supports bit-mask flags: `removed` (ignored by all queries), `clear` (blocks bodies, not rays),
 *   and `glass` (sight rays pass through, projectile rays still hit).
 */
export class BoxIndex {
  private readonly cells: Int32Array[];
  private readonly columns: number;
  private readonly rows: number;
  private readonly left: number;
  private readonly top: number;
  private readonly cellSize: number;

  private readonly seen: Uint32Array;
  private stamp = 0;

  /** Indices filled by `gather` / `gatherAabb`, valid up to the count returned. */
  readonly found: Int32Array;
  /** The box the last `ray` stopped at, or `undefined` on a miss. */
  lastHit: Box | undefined;
  /** The index of `lastHit` in `boxes`, or `-1` on a miss. */
  lastHitIndex = -1;

  /** Boxes removed from all queries, by index (`1` = removed). */
  readonly removed: Uint8Array;
  /** Boxes that stop bodies but let rays through (`1` = clear). */
  readonly clear: Uint8Array;
  /** Glass boxes that sight rays pass through while non-sight rays still hit (`1` = glass). */
  readonly glass: Uint8Array;

  readonly boxes: readonly Box[];

  constructor(boxes: readonly Box[], cellSize = 4) {
    this.boxes = boxes;
    this.cellSize = cellSize > 0 ? cellSize : 1;

    let left = boxes[0]?.min[0] ?? 0;
    let top = boxes[0]?.min[2] ?? 0;
    let right = left;
    let bottom = top;
    for (let i = 0; i < boxes.length; i++) {
      const b = boxes[i]!;
      const minX = b.min[0]!;
      const minZ = b.min[2]!;
      const maxX = b.max[0]!;
      const maxZ = b.max[2]!;
      if (minX < left) left = minX;
      if (minZ < top) top = minZ;
      if (maxX > right) right = maxX;
      if (maxZ > bottom) bottom = maxZ;
    }

    this.left = left;
    this.top = top;
    this.columns = Math.max(1, Math.ceil((right - left) / this.cellSize));
    this.rows = Math.max(1, Math.ceil((bottom - top) / this.cellSize));

    const tempCells: number[][] = Array.from({ length: this.columns * this.rows }, () => []);
    for (let i = 0; i < boxes.length; i++) {
      const box = boxes[i]!;
      const r0 = this.row(box.min[2]!);
      const r1 = this.row(box.max[2]!);
      const c0 = this.column(box.min[0]!);
      const c1 = this.column(box.max[0]!);
      for (let r = r0; r <= r1; r++) {
        const rowOffset = r * this.columns;
        for (let c = c0; c <= c1; c++) {
          tempCells[rowOffset + c]!.push(i);
        }
      }
    }

    this.cells = tempCells.map((list) => Int32Array.from(list));
    this.seen = new Uint32Array(boxes.length);
    this.found = new Int32Array(boxes.length);
    this.removed = new Uint8Array(boxes.length);
    this.clear = new Uint8Array(boxes.length);
    this.glass = new Uint8Array(boxes.length);
  }

  letRaysThrough(i: number): void {
    this.clear[i] = 1;
  }

  letSightThrough(i: number): void {
    this.glass[i] = 1;
  }

  remove(i: number): void {
    this.removed[i] = 1;
  }

  restore(i: number): void {
    this.removed[i] = 0;
  }

  private column(x: number): number {
    const c = Math.floor((x - this.left) / this.cellSize);
    if (c < 0) return 0;
    if (c >= this.columns) return this.columns - 1;
    return c;
  }

  private row(z: number): number {
    const r = Math.floor((z - this.top) / this.cellSize);
    if (r < 0) return 0;
    if (r >= this.rows) return this.rows - 1;
    return r;
  }

  private nextStamp(): number {
    this.stamp = (this.stamp + 1) >>> 0;
    if (this.stamp === 0) {
      this.seen.fill(0);
      this.stamp = 1;
    }
    return this.stamp;
  }

  /**
   * Fills `found[0..count)` with ascending box indices whose cells overlap `(x ± radius, z ± radius)`.
   * Zero allocations.
   */
  gather(x: number, z: number, radius: number): number {
    return this.gatherAabb(x - radius, z - radius, x + radius, z + radius);
  }

  /**
   * Fills `found[0..count)` with ascending box indices whose cells overlap `[minX..maxX] x [minZ..maxZ]`.
   * Zero allocations.
   */
  gatherAabb(minX: number, minZ: number, maxX: number, maxZ: number): number {
    if (this.boxes.length === 0) return 0;
    const stamp = this.nextStamp();
    let count = 0;
    const firstRow = this.row(minZ);
    const lastRow = this.row(maxZ);
    const firstCol = this.column(minX);
    const lastCol = this.column(maxX);

    for (let r = firstRow; r <= lastRow; r++) {
      const rowOffset = r * this.columns;
      for (let c = firstCol; c <= lastCol; c++) {
        const cell = this.cells[rowOffset + c]!;
        for (let k = 0; k < cell.length; k++) {
          const idx = cell[k]!;
          if (this.seen[idx] === stamp || this.removed[idx] !== 0) continue;
          this.seen[idx] = stamp;
          this.found[count++] = idx;
        }
      }
    }
    sortInt32Range(this.found, count);
    return count;
  }

  /**
   * Casts a ray through the 2D grid (DDA traversal) and returns distance to nearest hit box,
   * or `Infinity` on miss. Sets `lastHit` and `lastHitIndex`. Zero allocations.
   */
  ray(origin: VecLike, dir: VecLike, sight = false): number {
    this.lastHit = undefined;
    this.lastHitIndex = -1;
    if (this.boxes.length === 0) return Infinity;

    const ox = origin[0]!;
    const oy = origin[1]!;
    const oz = origin[2]!;
    const dx = dir[0]!;
    const dy = dir[1]!;
    const dz = dir[2]!;

    const right = this.left + this.columns * this.cellSize;
    const bottom = this.top + this.rows * this.cellSize;

    let enter = 0;
    let exit = Infinity;

    if (dx === 0) {
      if (ox < this.left || ox > right) return Infinity;
    } else {
      const a = (this.left - ox) / dx;
      const b = (right - ox) / dx;
      if (a < b) {
        if (a > enter) enter = a;
        if (b < exit) exit = b;
      } else {
        if (b > enter) enter = b;
        if (a < exit) exit = a;
      }
    }

    if (dz === 0) {
      if (oz < this.top || oz > bottom) return Infinity;
    } else {
      const a = (this.top - oz) / dz;
      const b = (bottom - oz) / dz;
      if (a < b) {
        if (a > enter) enter = a;
        if (b < exit) exit = b;
      } else {
        if (b > enter) enter = b;
        if (a < exit) exit = a;
      }
    }

    if (enter > exit) return Infinity;

    let column = this.column(ox + dx * enter);
    let row = this.row(oz + dz * enter);
    const stepColumn = dx > 0 ? 1 : -1;
    const stepRow = dz > 0 ? 1 : -1;
    const columnDelta = dx === 0 ? Infinity : this.cellSize / Math.abs(dx);
    const rowDelta = dz === 0 ? Infinity : this.cellSize / Math.abs(dz);
    let nextColumn =
      dx === 0 ? Infinity : (this.left + (column + (dx > 0 ? 1 : 0)) * this.cellSize - ox) / dx;
    let nextRow =
      dz === 0 ? Infinity : (this.top + (row + (dz > 0 ? 1 : 0)) * this.cellSize - oz) / dz;

    const stamp = this.nextStamp();
    let nearest = Infinity;

    for (;;) {
      const cell = this.cells[row * this.columns + column]!;
      for (let k = 0; k < cell.length; k++) {
        const idx = cell[k]!;
        if (
          this.seen[idx] === stamp ||
          this.removed[idx] !== 0 ||
          this.clear[idx] !== 0 ||
          (sight && this.glass[idx] !== 0)
        ) {
          continue;
        }
        this.seen[idx] = stamp;
        const box = this.boxes[idx]!;
        const hit = rayBoxRaw(
          ox,
          oy,
          oz,
          dx,
          dy,
          dz,
          box.min[0]!,
          box.min[1]!,
          box.min[2]!,
          box.max[0]!,
          box.max[1]!,
          box.max[2]!,
        );
        if (hit < nearest) {
          nearest = hit;
          this.lastHit = box;
          this.lastHitIndex = idx;
        }
      }

      const leave = nextColumn < nextRow ? nextColumn : nextRow;
      if (nearest <= leave || leave > exit) return nearest;

      if (nextColumn < nextRow) {
        column += stepColumn;
        nextColumn += columnDelta;
      } else {
        row += stepRow;
        nextRow += rowDelta;
      }
      if (column < 0 || column >= this.columns || row < 0 || row >= this.rows) {
        return nearest;
      }
    }
  }
}

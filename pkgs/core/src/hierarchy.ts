/**
 * Built-in `Transform` and flat topological `Hierarchy` tables with
 * 1-pass non-recursive `propagateTransforms(store)`.
 */

import { mat4FromTrs, mat4Identity, mat4Multiply, type Mat4 } from './math.ts';
import { defineTable, t, type EntityId, type WorldStore } from './store.ts';

/**
 * Built-in spatial Transform table (`lifetime: 'scene'`, `sync: 'replicated'`).
 * Local TRS (`x,y,z`, `rx,ry,rz`, `sx,sy,sz`) plus computed world position (`wx,wy,wz`).
 * Full 4x4 world matrices live in the parallel flat `Float32Array` returned by `propagateTransforms`.
 */
export const Transform = defineTable(
  'Transform',
  {
    x: t.f32(0),
    y: t.f32(0),
    z: t.f32(0),
    rx: t.f32(0),
    ry: t.f32(0),
    rz: t.f32(0),
    sx: t.f32(1),
    sy: t.f32(1),
    sz: t.f32(1),
    wx: t.f32(0),
    wy: t.f32(0),
    wz: t.f32(0),
  },
  { lifetime: 'scene', sync: 'replicated' },
);

/**
 * Built-in flat topological Hierarchy table (`lifetime: 'scene'`, `sync: 'replicated'`).
 * Rows are maintained in ascending `depth` order (parents strictly before children)
 * so transform propagation executes in a single non-recursive pass.
 */
export const Hierarchy = defineTable(
  'Hierarchy',
  {
    parent: t.entity(0),
    socketId: t.i32(-1),
    depth: t.i32(0),
  },
  { lifetime: 'scene', sync: 'replicated' },
);

interface WorldMatrixCache {
  matrices: Float32Array;
  localScratch: Float32Array;
  sortedAtTick: number;
  /** The tick of the store at the last propagation, or -1 before the first. */
  propagatedAtTick: number;
}

const matrixCaches = new WeakMap<WorldStore, WorldMatrixCache>();

function getMatrixCache(store: WorldStore, requiredRows: number): WorldMatrixCache {
  let cache = matrixCaches.get(store);
  if (!cache) {
    const cap = Math.max(16, requiredRows);
    cache = {
      matrices: new Float32Array(cap * 16),
      localScratch: new Float32Array(16),
      sortedAtTick: -1,
      propagatedAtTick: -1,
    };
    matrixCaches.set(store, cache);
  } else if (requiredRows * 16 > cache.matrices.length) {
    let cap = Math.max(16, cache.matrices.length / 16);
    while (cap < requiredRows) cap *= 2;
    cache.matrices = new Float32Array(cap * 16);
  }
  return cache;
}

/**
 * Sets `parent` (and optional bone `socketId`) for `child` in `Hierarchy`.
 * Detects cycles and updates topological depths non-recursively.
 */
export function setParent(
  store: WorldStore,
  child: EntityId,
  parent: EntityId,
  socketId = -1,
): void {
  if (child === parent && parent !== 0) {
    throw new Error(`Hierarchy cycle: entity ${child} cannot be its own parent`);
  }
  const hier = store.table(Hierarchy);

  // Non-recursive cycle detection walking up from `parent`
  if (parent !== 0) {
    let cursor = parent;
    let steps = 0;
    const limit = hier.count + 2;
    while (cursor !== 0) {
      if (cursor === child) {
        throw new Error(`Hierarchy cycle detected parenting ${child} under ${parent}`);
      }
      const pRow = hier.rowOf(cursor);
      if (pRow === -1) break;
      cursor = (hier.columns.parent as Int32Array)[pRow]!;
      steps += 1;
      if (steps > limit) {
        throw new Error('Existing hierarchy cycle detected');
      }
    }
  }

  let depth = 0;
  if (parent !== 0) {
    const pRow = hier.rowOf(parent);
    if (pRow === -1) {
      hier.insert(parent, { parent: 0, socketId: -1, depth: 0 });
      depth = 1;
    } else {
      depth = (hier.columns.depth as Int32Array)[pRow]! + 1;
    }
  }

  hier.insert(child, { parent, socketId, depth });
  recomputeHierarchyDepths(store);
}

/**
 * Recomputes `depth` for all rows in `Hierarchy` non-recursively and sorts rows
 * in ascending `depth` order so every parent precedes all of its descendants.
 */
export function recomputeHierarchyDepths(store: WorldStore): void {
  if (!store.isTablePopulated(Hierarchy)) return;
  const hier = store.table(Hierarchy);
  const count = hier.count;
  const parents = hier.columns.parent as Int32Array;
  const depths = hier.columns.depth as Int32Array;

  // Compute exact depth by walking upward per row (bounded by count, non-recursive).
  for (let row = 0; row < count; row++) {
    let d = 0;
    let p = parents[row]!;
    let guard = 0;
    while (p !== 0) {
      d += 1;
      const pRow = hier.rowOf(p);
      if (pRow === -1) break;
      p = parents[pRow]!;
      guard += 1;
      if (guard > count) {
        throw new Error('Hierarchy cycle detected during depth recomputation');
      }
    }
    depths[row] = d;
  }

  // Sort rows in ascending depth order, keeping the order of rows of one depth (parent always before child).
  const sorted = Array.from(hier.entities.subarray(0, count));
  const depthByEntity = new Map(sorted.map((entity, row) => [entity, depths[row]!]));
  sorted.sort((a, b) => depthByEntity.get(a)! - depthByEntity.get(b)!);
  for (let row = 0; row < count; row++) hier.swapRows(row, hier.rowOf(sorted[row]!));

  hier.markChanged();
  const cache = matrixCaches.get(store);
  if (cache) {
    cache.sortedAtTick = hier.changedTick;
  }
}

/**
 * Propagates local TRS in `Transform` through the flat topological `Hierarchy` table
 * in a single non-recursive pass. Does nothing while neither table has changed since the last call.
 *
 * Returns the flat `Float32Array` of column-major 4x4 world matrices indexed by
 * `Transform` row (`row * 16 .. row * 16 + 16`).
 */
export function propagateTransforms(store: WorldStore): Float32Array {
  if (!store.isTablePopulated(Transform)) {
    return getMatrixCache(store, 0).matrices;
  }

  const xform = store.table(Transform);
  const count = xform.count;
  const cache = getMatrixCache(store, count);
  const worldMats = cache.matrices;
  // A change in the tick of the last propagation may have come after it, so that tick counts as changed.
  const changedTick = Math.max(xform.changedTick, store.getChangedTick(Hierarchy));
  if (changedTick < cache.propagatedAtTick) return worldMats;
  cache.propagatedAtTick = store.tick;

  const lx = xform.columns.x as Float32Array;
  const ly = xform.columns.y as Float32Array;
  const lz = xform.columns.z as Float32Array;
  const rx = xform.columns.rx as Float32Array;
  const ry = xform.columns.ry as Float32Array;
  const rz = xform.columns.rz as Float32Array;
  const sx = xform.columns.sx as Float32Array;
  const sy = xform.columns.sy as Float32Array;
  const sz = xform.columns.sz as Float32Array;
  const wx = xform.columns.wx as Float32Array;
  const wy = xform.columns.wy as Float32Array;
  const wz = xform.columns.wz as Float32Array;

  // Step 1: Build local TRS matrices for all Transform rows directly into worldMats.
  for (let row = 0; row < count; row++) {
    const off = row * 16;
    mat4FromTrs(
      worldMats,
      lx[row]!,
      ly[row]!,
      lz[row]!,
      rx[row]!,
      ry[row]!,
      rz[row]!,
      sx[row]!,
      sy[row]!,
      sz[row]!,
      off,
    );
    wx[row] = lx[row]!;
    wy[row] = ly[row]!;
    wz[row] = lz[row]!;
  }

  // Step 2: Single non-recursive pass over topologically ordered Hierarchy rows.
  if (store.isTablePopulated(Hierarchy)) {
    const hier = store.table(Hierarchy);
    if (cache.sortedAtTick !== hier.changedTick) {
      recomputeHierarchyDepths(store);
      cache.sortedAtTick = hier.changedTick;
    }

    const hCount = hier.count;
    const hEntities = hier.entities;
    const hParents = hier.columns.parent as Int32Array;
    const localScratch = cache.localScratch;

    for (let hRow = 0; hRow < hCount; hRow++) {
      const parentEntity = hParents[hRow]!;
      if (parentEntity === 0) continue;

      const childEntity = hEntities[hRow]!;
      const childRow = xform.rowOf(childEntity);
      if (childRow === -1) continue;

      const parentRow = xform.rowOf(parentEntity);
      if (parentRow === -1) continue;

      const childOff = childRow * 16;
      const parentOff = parentRow * 16;

      // Copy child's local matrix into scratch, then multiply parentWorld * childLocal -> childWorld.
      for (let k = 0; k < 16; k++) {
        localScratch[k] = worldMats[childOff + k]!;
      }
      mat4Multiply(worldMats, worldMats, localScratch, childOff, parentOff, 0);

      wx[childRow] = worldMats[childOff + 12]!;
      wy[childRow] = worldMats[childOff + 13]!;
      wz[childRow] = worldMats[childOff + 14]!;
    }
  }

  return worldMats;
}

/**
 * Reads an entity's computed 4x4 world matrix into `out` (or a new `Float32Array(16)`),
 * or returns `null` if the entity has no `Transform`.
 */
export function getWorldMatrix(
  store: WorldStore,
  entity: EntityId,
  out: Mat4 = mat4Identity(new Float32Array(16)),
): Mat4 | null {
  if (!store.isTablePopulated(Transform)) return null;
  const xform = store.table(Transform);
  const row = xform.rowOf(entity);
  if (row === -1) return null;
  const cache = matrixCaches.get(store);
  if (!cache) {
    propagateTransforms(store);
  }
  const mats = matrixCaches.get(store)!.matrices;
  const off = row * 16;
  for (let i = 0; i < 16; i++) {
    out[i] = mats[off + i]!;
  }
  return out;
}

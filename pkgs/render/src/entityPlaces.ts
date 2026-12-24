/**
 * Finds where the entities of a scene are in the picture of a running game, so that Studio can outline and choose them.
 *
 * In a 3D scene an entity takes up a box as large as its scale, which is how boxes and solids are sized. An entity
 * without a shape of its own, such as a place to appear at, gets a box of one unit. In a 2D game the places are those of
 * the sprites that name their `entity`.
 */

import { Hierarchy, Transform, getWorldMatrix, type EntityId, type MountedScene, type WorldStore } from '@periberri/core';
import { invertMatrix43D, multiplyMatrix43D, type PerspectiveCamera3D } from './scene3d.ts';

/** Part of a view, in shares of its width and height. */
export interface ViewRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** A line in a view, from `x0`, `y0` to `x1`, `y1`, in shares of its width and height. */
export type ViewLine = readonly [x0: number, y0: number, x1: number, y1: number];

export interface EntityOutline {
  readonly lines: readonly ViewLine[];
  /** The middle of the entity. For one behind the camera it lies outside the view, on the side to turn to. */
  readonly center: readonly [x: number, y: number];
}

const spriteRects = new Map<object, ReadonlyMap<EntityId, ViewRect>>();

/** Keeps where `source`, a pass that draws sprites, has drawn entities in this frame, the front one last. */
export function recordSpriteRects(source: object, rects: ReadonlyMap<EntityId, ViewRect>): void {
  spriteRects.set(source, rects);
}

/** Whether sprites tell the places of their entities, as they do in a 2D game that names them. */
export function hasSpriteRects(): boolean {
  return [...spriteRects.values()].some((rects) => rects.size > 0);
}

/** Corners of a box, each a bit for x, y and z. Two corners that differ in one bit share an edge. */
const CORNERS = [0, 1, 2, 3, 4, 5, 6, 7] as const;
const EDGES = CORNERS.flatMap((a) => [1, 2, 4].filter((bit) => (a & bit) === 0).map((bit) => [a, a | bit] as const));
const NEAR_W = 1e-3;

type Vec4 = readonly [number, number, number, number];

function transformPoint(m: ArrayLike<number>, x: number, y: number, z: number): Vec4 {
  return [
    m[0]! * x + m[4]! * y + m[8]! * z + m[12]!,
    m[1]! * x + m[5]! * y + m[9]! * z + m[13]!,
    m[2]! * x + m[6]! * y + m[10]! * z + m[14]!,
    m[3]! * x + m[7]! * y + m[11]! * z + m[15]!,
  ];
}

function toView([x, y, , w]: Vec4): [number, number] {
  return [(x / w + 1) / 2, (1 - y / w) / 2];
}

/** The part of the line from `a` to `b` in front of the camera, in the view, or `null` when all of it is behind. */
function projectLine(a: Vec4, b: Vec4): ViewLine | null {
  if (a[3] < NEAR_W && b[3] < NEAR_W) return null;
  const cut = (from: Vec4, to: Vec4): Vec4 => {
    if (from[3] >= NEAR_W) return from;
    const share = (NEAR_W - from[3]) / (to[3] - from[3]);
    return [0, 1, 2, 3].map((i) => from[i]! + (to[i]! - from[i]!) * share) as unknown as Vec4;
  };
  return [...toView(cut(a, b)), ...toView(cut(b, a))];
}

/** Every entity that hangs from `root`, and `root` itself, first. */
function collectBranch(store: WorldStore, root: EntityId): EntityId[] {
  const branch = [root];
  if (!store.isTablePopulated(Hierarchy)) return branch;
  const { columns, entities, count } = store.table(Hierarchy);
  const inBranch = new Set(branch);
  // Parents come before their children.
  for (let row = 0; row < count; row++) {
    if (!inBranch.has(columns.parent[row] as EntityId)) continue;
    const entity = entities[row] as EntityId;
    inBranch.add(entity);
    branch.push(entity);
  }
  return branch;
}

/** Tells which entities have a box. One that only holds others together, at the scale of 1, has none. */
function createBoxTest(store: WorldStore): (entity: EntityId) => boolean {
  const parents = new Set<number>();
  if (store.isTablePopulated(Hierarchy)) {
    const { columns, count } = store.table(Hierarchy);
    for (let row = 0; row < count; row++) parents.add(columns.parent[row] as number);
  }
  return (entity) => {
    if (!parents.has(entity)) return true;
    const place = store.table(Transform).get(entity);
    return place !== null && place !== undefined && (place.sx !== 1 || place.sy !== 1 || place.sz !== 1);
  };
}

function unionRects(rects: readonly ViewRect[]): ViewRect {
  return {
    left: Math.min(...rects.map((r) => r.left)),
    top: Math.min(...rects.map((r) => r.top)),
    right: Math.max(...rects.map((r) => r.right)),
    bottom: Math.max(...rects.map((r) => r.bottom)),
  };
}

function outlineSprites(branch: readonly EntityId[]): EntityOutline | null {
  const rects = [...spriteRects.values()].flatMap((drawn) => branch.flatMap((entity) => drawn.get(entity) ?? []));
  if (rects.length === 0) return null;
  const { left, top, right, bottom } = unionRects(rects);
  return {
    lines: [
      [left, top, right, top],
      [right, top, right, bottom],
      [right, bottom, left, bottom],
      [left, bottom, left, top],
    ],
    center: [(left + right) / 2, (top + bottom) / 2],
  };
}

/** One box round all of `branch`, turned the way its first entity is. */
function outlineBoxes(store: WorldStore, branch: readonly EntityId[], camera: PerspectiveCamera3D): EntityOutline | null {
  const frame = getWorldMatrix(store, branch[0]!);
  if (!frame) return null;
  const toFrame = new Float32Array(16);
  // A frame squashed flat cannot be turned back. The box then follows the axes of the world.
  if (!invertMatrix43D(toFrame, frame)) invertMatrix43D(frame, toFrame);

  const hasBox = createBoxTest(store);
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  const world = new Float32Array(16);
  const local = new Float32Array(16);
  for (const entity of branch) {
    if (!hasBox(entity) || !getWorldMatrix(store, entity, world)) continue;
    multiplyMatrix43D(local, toFrame, world);
    for (let axis = 0; axis < 3; axis++) {
      const reach = (Math.abs(local[axis]!) + Math.abs(local[4 + axis]!) + Math.abs(local[8 + axis]!)) / 2;
      low[axis] = Math.min(low[axis]!, local[12 + axis]! - reach);
      high[axis] = Math.max(high[axis]!, local[12 + axis]! + reach);
    }
  }
  if (low[0] === Infinity) return null;

  const toClip = multiplyMatrix43D(new Float32Array(16), camera.viewProjMatrix, frame);
  const corners = CORNERS.map((corner) =>
    transformPoint(
      toClip,
      (corner & 1 ? high : low)[0]!,
      (corner & 2 ? high : low)[1]!,
      (corner & 4 ? high : low)[2]!,
    ),
  );
  const middle = transformPoint(toClip, (low[0]! + high[0]!) / 2, (low[1]! + high[1]!) / 2, (low[2]! + high[2]!) / 2);
  let center = toView([middle[0], middle[1], middle[2], Math.max(Math.abs(middle[3]), NEAR_W)]);
  if (middle[3] < NEAR_W) {
    const [x, y] = [center[0] - 0.5, center[1] - 0.5];
    const push = 1 / Math.max(Math.abs(x), Math.abs(y), 1e-6);
    center = [0.5 + x * push, 0.5 + y * push];
  }
  const lines = EDGES.map(([a, b]) => projectLine(corners[a]!, corners[b]!)).filter((line) => line !== null);
  return { lines, center };
}

/** Outlines the entity at `path` of `MountedScene.byPath` with all that hangs from it. `camera` is that of a 3D scene. */
export function outlineEntity(
  store: WorldStore,
  scene: MountedScene,
  path: string,
  camera: PerspectiveCamera3D | null,
): EntityOutline | null {
  const entity = scene.byPath.get(path);
  if (entity === undefined || !store.isAlive(entity)) return null;
  const branch = collectBranch(store, entity);
  return outlineSprites(branch) ?? (camera && outlineBoxes(store, branch, camera));
}

/** How far along the ray from `origin` by `direction` the unit box of `toBox` starts, or `null` when it is missed. */
function hitBox(toBox: Float32Array, origin: Vec4, direction: Vec4): number | null {
  let enter = 0;
  let leave = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    const at = toBox[axis]! * origin[0] + toBox[4 + axis]! * origin[1] + toBox[8 + axis]! * origin[2] + toBox[12 + axis]!;
    const step = toBox[axis]! * direction[0] + toBox[4 + axis]! * direction[1] + toBox[8 + axis]! * direction[2];
    if (step === 0) {
      if (Math.abs(at) > 0.5) return null;
      continue;
    }
    const [a, b] = [(-0.5 - at) / step, (0.5 - at) / step];
    enter = Math.max(enter, Math.min(a, b));
    leave = Math.min(leave, Math.max(a, b));
  }
  // A box that the camera is inside of would cover everything.
  return enter > 0 && enter <= leave ? enter : null;
}

/** The entity of the scene file that the entity at `path` comes from: the instance, for a part of a prefab. */
function ownerPath(scene: MountedScene, path: string): string {
  for (let end = path.indexOf('/'); end >= 0; end = path.indexOf('/', end + 1)) {
    if (scene.byPath.has(path.slice(0, end))) return path.slice(0, end);
  }
  return path;
}

/**
 * The entities at a point of the view, in shares of its width and height, from front to back, by their path in
 * `MountedScene.byPath`. A part of a prefab counts as the instance it belongs to.
 */
export function pickEntities(
  store: WorldStore,
  scene: MountedScene,
  camera: PerspectiveCamera3D | null,
  x: number,
  y: number,
): string[] {
  const pathOf = new Map([...scene.byPath].map(([path, entity]) => [entity, path]));
  const inSprites = [...spriteRects.values()].flatMap((rects) =>
    [...rects]
      .filter(([, { left, top, right, bottom }]) => x >= left && x <= right && y >= top && y <= bottom)
      .map(([entity]) => pathOf.get(entity))
      .reverse(),
  );

  const inBoxes: { path: string; distance: number }[] = [];
  const toWorld = new Float32Array(16);
  if (camera && invertMatrix43D(toWorld, camera.viewProjMatrix)) {
    const unproject = (depth: number): Vec4 => {
      const [px, py, pz, w] = transformPoint(toWorld, x * 2 - 1, 1 - y * 2, depth);
      return [px / w, py / w, pz / w, 1];
    };
    const origin = unproject(0);
    const far = unproject(1);
    const direction: Vec4 = [far[0] - origin[0], far[1] - origin[1], far[2] - origin[2], 0];
    const hasBox = createBoxTest(store);
    const world = new Float32Array(16);
    const toBox = new Float32Array(16);
    for (const [path, entity] of scene.byPath) {
      if (!store.isAlive(entity) || !hasBox(entity) || !getWorldMatrix(store, entity, world)) continue;
      if (!invertMatrix43D(toBox, world)) continue;
      const distance = hitBox(toBox, origin, direction);
      if (distance !== null) inBoxes.push({ path, distance });
    }
    inBoxes.sort((a, b) => a.distance - b.distance);
  }
  const paths = [...inSprites.filter((path) => path !== undefined), ...inBoxes.map(({ path }) => path)];
  return [...new Set(paths.map((path) => ownerPath(scene, path)))];
}

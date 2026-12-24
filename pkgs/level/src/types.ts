/**
 * Plain-data Level Intermediate Representation (IR).
 *
 * Genre-agnostic and renderer-independent: rendering, spatial collision (`BoxIndex`),
 * tactical navigation (`BakedNav`), and minimap rendering all derive from the same data.
 */

import { BoxIndex } from '@periberri/core';

export type Vec2Tuple = [number, number];
export type Vec3Tuple = [number, number, number];
export type Range = [number, number];

/** An axis-aligned rectangle seen from above (XZ plane). */
export interface Area {
  x: Range;
  z: Range;
}

/** Horizontal axis along which a doorway or wall runs. */
export type Axis = 'x' | 'z';

/** A 2D point seen from above: `[x, z]`. */
export type MapPoint = [x: number, z: number];

/** Standard material finishes, extensible with custom string names. */
export type StandardFinish =
  | 'white'
  | 'floor'
  | 'orange'
  | 'blue'
  | 'dark'
  | 'glass'
  | 'light'
  | 'asphalt'
  | 'concrete'
  | 'pink'
  | 'mint'
  | 'lilac'
  | 'cream'
  | 'whiteWall'
  | 'pinkWall'
  | 'mintWall'
  | 'lilacWall'
  | 'creamWall'
  | 'chocolate'
  | 'grass'
  | 'wood'
  | 'stone'
  | 'metal'
  | 'brick';

export type Finish = StandardFinish | (string & {});

/** A sheet of glass represented as triangle vertices wound to face the visible side. */
export interface Glazing {
  vertices: Vec3Tuple[];
}

/**
 * Minimap representation overriding raw box rendering for composite features
 * (stair flights, rotated walls, or hidden trim).
 */
export type MapPart =
  | { kind: 'flight' }
  | { kind: 'line'; a: MapPoint; b: MapPoint; width: number }
  | { kind: 'none' };

/**
 * Axis-aligned solid box. Compatible with `@periberri/core`'s `Box` interface.
 */
export interface Solid {
  finish: Finish;
  min: Vec3Tuple;
  max: Vec3Tuple;
  /** Shatters on impact and is removed from collision/sight queries once broken. */
  breakable?: boolean;
  /** Minimum impact speed (m/s) for a vehicle to break this pane; shared references break together. */
  crash?: { speed: number };
  /** Shared sloped glass sheet represented by stepped collision boxes. */
  glazing?: Glazing;
  /** Ground tread drawn with sun shadows and excluded from box AO bake. */
  terrain?: true;
  /** Collision-only proxy not rendered as a box mesh. */
  render?: false;
  /** Composite minimap override. */
  map?: MapPart;
  /** Optional integer tag propagated to `BoxIndex`. */
  tag?: number;
}

/** A fixed axle around which a decorative or mechanical assembly rotates at constant angular speed. */
export interface Axle {
  /** Center point of the axle. */
  hub: Vec3Tuple;
  /** Unit axis direction (right-hand rule rotation). */
  axis: Vec3Tuple;
  /** Angular speed in radians per second. */
  speed: number;
}

/** Sliding door mechanism moving along its wall axis. */
export interface SlidingDoorMechanism {
  kind: 'slidingDoor';
  id?: string;
  finish: Finish;
  axis: Axis;
  span: Range;
  across: Range;
  y: Range;
  slide: 1 | -1;
  openSpeed?: number;
  triggerRadius?: number;
  fittings?: { finish: Finish; vertices: Vec3Tuple[] }[];
}

/** Hinged swinging door mechanism. */
export interface HingeDoorMechanism {
  kind: 'hingeDoor';
  id?: string;
  finish: Finish;
  hinge: Vec3Tuple;
  width: number;
  height: number;
  thickness: number;
  closedYaw: number;
  openYaw: number;
  openSpeed?: number;
  triggerRadius?: number;
}

/** Moving lift / elevator car running along a vertical or inclined shaft. */
export interface LiftMechanism {
  kind: 'lift';
  id?: string;
  x: Range;
  z: Range;
  /** Floor heights served, lowest first. */
  stops: number[];
  /** Optional display floor numbers per stop. */
  floors?: number[];
  /** Timetable phase offset in seconds. */
  phase: number;
  speed?: number;
  dwellSeconds?: number;
  /** Optional horizontal displacement from bottom to top stop for inclined lifts. */
  track?: [x: number, z: number];
  finish?: Finish;
}

/** Rotating mechanism turning continuously about a fixed `Axle`. */
export interface SpinnerMechanism {
  kind: 'spinner';
  id?: string;
  axle: Axle;
  surfaces?: { finish: Finish; vertices: Vec3Tuple[] }[];
}

export type MechanismDef =
  | SlidingDoorMechanism
  | HingeDoorMechanism
  | LiftMechanism
  | SpinnerMechanism;

/** Climbable ladder placed against a wall. */
export interface LadderDef {
  /** Foot of the ladder on the wall face. */
  p: Vec3Tuple;
  /** Outward facing yaw (0 = +Z, PI/2 = +X). */
  yaw: number;
  /** Climb height from foot to top ledge. */
  height: number;
  width: number;
}

/**
 * A floor slice pictured by the minimap while an entity stands within `area` and `y`.
 */
export interface MapFloor {
  /** Omitted = whole level. */
  area?: MapPoint[];
  y: Range;
  fromGround?: true;
}

/**
 * Ground surface drawn beneath boxes on the minimap (roads, plazas, water, building footprints).
 */
export interface MapGround {
  kind: 'road' | 'walk' | 'water' | 'park' | 'plaza' | 'building';
  points: MapPoint[];
  width?: number;
}

/** Tile flag bitmask constants for `TileLayer2D`. */
export const TileFlag = {
  None: 0,
  Solid: 1 << 0,
  OneWay: 1 << 1,
  Ladder: 1 << 2,
  Hazard: 1 << 3,
} as const;

/**
 * 2D tilemap layer for top-down RPG, platformer, and hybrid 2D/2.5D levels.
 */
export interface TileLayer2D {
  name: string;
  width: number;
  height: number;
  tileSize: number;
  /** Row-major tile IDs (`0` = empty, `> 0` = tile index). */
  tiles: Uint16Array | number[];
  /** Whether non-zero tiles block movement by default (when `flags` is omitted). */
  collidable?: boolean;
  /** Optional per-tile flag bitmask (`TileFlag`). */
  flags?: Uint8Array;
  zOrder?: number;
  originX?: number;
  originY?: number;
}

/** Named region in a level (building, room, plaza). */
export interface PlaceArea extends Area {
  name: string;
  y?: Range;
}

/** Heightfield terrain control point (elliptical dome / plateau). */
export interface TerrainControlPoint {
  x: number;
  z: number;
  radiusX: number;
  radiusZ: number;
  height: number;
  /** Flat top fraction in `[0, 1)`. Default `0`. */
  flat?: number;
  /** Rotation angle in radians around the Y axis. Default `0`. */
  angle?: number;
}

/** Deterministic grid heightfield terrain. */
export interface TerrainData {
  width: number;
  depth: number;
  spacing: number;
  baseHeight?: number;
  heights: Float32Array;
  paint?: number;
  controlPoints?: readonly TerrainControlPoint[];
}

/** Complete plain-data Level IR. */
export interface LevelData {
  id?: string;
  /** Level width along X centered on the origin. */
  size: number;
  /** Level depth along Z centered on the origin (defaults to `size`). */
  depth?: number;
  playArea: Area;
  terrain?: TerrainData;
  solids: Solid[];
  decor?: Solid[];
  mechanisms?: MechanismDef[];
  ladders?: LadderDef[];
  spawns: Vec3Tuple[];
  pickups?: Vec3Tuple[];
  places?: PlaceArea[];
  mapFloors?: MapFloor[];
  mapGround?: MapGround[];
  tileLayers?: TileLayer2D[];
  /** Optional cached spatial index over `solids`. */
  boxIndex?: BoxIndex;
}

/**
 * Builds a `@periberri/core` `BoxIndex` from level solids, marking `'glass'` solids
 * as sight-transparent automatically.
 */
export function buildLevelBoxIndex(solids: readonly Solid[], cellSize = 4): BoxIndex {
  const index = new BoxIndex(solids, cellSize);
  for (let i = 0; i < solids.length; i++) {
    const s = solids[i]!;
    if (s.finish === 'glass') {
      index.letSightThrough(i);
    }
  }
  return index;
}

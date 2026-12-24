/**
 * Level Sketch Compiler (`LevelSketch` -> `LevelData`).
 *
 * Compiles high-level terrain control points, rotated multi-floor buildings
 * (with rooms, shafts/stairs, openings, and automatic slope foundations), and
 * cubic Bezier roads (sampled every 5m by default) into plain-data `Solid[]`,
 * `MapFloor[]`, `MapGround[]`, mechanisms, ladders, and a ready `BoxIndex`.
 */

import { buildTerrain, terrainHeight } from './terrain.ts';
import {
  buildLevelBoxIndex,
  type Area,
  type Finish,
  type LadderDef,
  type LevelData,
  type MapFloor,
  type MapGround,
  type MapPoint,
  type MechanismDef,
  type PlaceArea,
  type Range,
  type Solid,
  type TerrainControlPoint,
  type TerrainData,
  type TileLayer2D,
  type Vec3Tuple,
} from './types.ts';

export type CardinalSide = 'north' | 'south' | 'east' | 'west';

export interface SketchOpening {
  wall: CardinalSide;
  /** 0-based floor index. */
  floor: number;
  /** Offset along the wall from its midpoint (metres). */
  offset: number;
  width: number;
  height: number;
  /** Height of opening bottom above floor (default `0` for doors, `0.9` for windows). */
  sill?: number;
  kind: 'door' | 'window';
  /** Emits a breakable glass pane for windows (default `true`). */
  glass?: boolean;
  /** Emits a sliding door mechanism for doors (default `true` on axis-aligned buildings). */
  mechanism?: boolean;
}

export interface SketchRoom {
  name?: string;
  floor: number;
  /** Local X bounds relative to building center. */
  x: Range;
  /** Local Z bounds relative to building center. */
  z: Range;
  walls?: readonly CardinalSide[];
  doorWall?: CardinalSide;
  doorWidth?: number;
}

export interface SketchShaft {
  kind: 'stairs' | 'ladder' | 'lift';
  /** Center X, Z in building-local coordinates. */
  x: number;
  z: number;
  width: number;
  depth: number;
  fromFloor: number;
  toFloor: number;
  /** Ascent direction in building-local space (for stairs / ladder facing). */
  direction?: CardinalSide;
}

export interface SketchBuilding {
  id?: string;
  /** World center X, Z. */
  x: number;
  z: number;
  width: number;
  depth: number;
  /** Yaw rotation around Y axis in radians (default `0`). */
  angle?: number;
  /** Number of storeys (>= 1). */
  floors: number;
  /** Height of each storey in metres (default `3.2`). */
  floorHeight?: number;
  /** Exterior & partition wall thickness in metres (default `0.3`). */
  wallThickness?: number;
  /** Floor/roof slab thickness in metres (default `0.25`). */
  slabThickness?: number;
  wallFinish?: Finish;
  floorFinish?: Finish;
  roofFinish?: Finish;
  /** Whether to place a roof slab on top of the highest floor (default `true`). */
  roof?: boolean;
  /** Explicit ground-floor elevation. When omitted, uses max terrain height under corners and builds a foundation down to min corner ground. */
  baseY?: number;
  rooms?: readonly SketchRoom[];
  shafts?: readonly SketchShaft[];
  openings?: readonly SketchOpening[];
}

export interface BezierRoadNode {
  /** Anchor point `[x, z]`. */
  p: MapPoint;
  /** Incoming Bezier control point in world XZ (defaults to `p`). */
  in?: MapPoint;
  /** Outgoing Bezier control point in world XZ (defaults to `p`). */
  out?: MapPoint;
}

export interface SketchRoad {
  id?: string;
  width: number;
  kind?: 'road' | 'walk';
  finish?: Finish;
  nodes: readonly BezierRoadNode[];
  /** Uniform sampling spacing along curve in metres (default `5`). */
  sampleSpacing?: number;
  /** Whether to emit thin road tread solids along sampled segments (default `false`). */
  emitSolids?: boolean;
}

export interface SketchSkybridge {
  id?: string;
  fromBuilding: string;
  toBuilding: string;
  /** 1-based storey index (`1` = Floor 1 at `1 * floorHeight`, or equal to `floors` for roof level). */
  floor: number;
  /** Walkway width in metres (default `2.6`). */
  width?: number;
  /** Railing height in metres (default `1.05`, `0` for none). */
  railingHeight?: number;
  finish?: Finish;
}

export interface LevelSketch {
  id?: string;
  size: number;
  depth?: number;
  playArea?: Area;
  terrain?: {
    spacing: number;
    baseHeight?: number;
    controlPoints: readonly TerrainControlPoint[];
  };
  buildings?: readonly SketchBuilding[];
  skybridges?: readonly SketchSkybridge[];
  roads?: readonly SketchRoad[];
  spawns?: Vec3Tuple[];
  pickups?: Vec3Tuple[];
  ladders?: LadderDef[];
  mechanisms?: MechanismDef[];
  tileLayers?: TileLayer2D[];
  /** Spatial index cell size (default `4`). */
  boxIndexCellSize?: number;
}

// ---------------------------------------------------------------------------
// Cubic Bezier Road Sampling
// ---------------------------------------------------------------------------

function evalCubicBezier(
  p0: MapPoint,
  p1: MapPoint,
  p2: MapPoint,
  p3: MapPoint,
  t: number,
): MapPoint {
  const u = 1 - t;
  const tt = t * t;
  const uu = u * u;
  const uuu = uu * u;
  const ttt = tt * t;
  return [
    uuu * p0[0] + 3 * uu * t * p1[0] + 3 * u * tt * p2[0] + ttt * p3[0],
    uuu * p0[1] + 3 * uu * t * p1[1] + 3 * u * tt * p2[1] + ttt * p3[1],
  ];
}

/**
 * Samples a cubic Bezier spline defined by `SketchRoad.nodes` at uniform arc-length
 * spacing (`sampleSpacing`, default `5` metres), always preserving the start and end anchors.
 */
export function sampleCubicBezierRoad(road: SketchRoad): MapPoint[] {
  const nodes = road.nodes;
  if (nodes.length === 0) return [];
  if (nodes.length === 1) return [[nodes[0]!.p[0], nodes[0]!.p[1]]];

  const spacing = Math.max(0.5, road.sampleSpacing ?? 5);
  const subSteps = 64;

  // Dense polyline for accurate arc-length parameterization
  const dense: MapPoint[] = [];
  const cumLen: number[] = [0];

  for (let seg = 0; seg < nodes.length - 1; seg++) {
    const a = nodes[seg]!;
    const b = nodes[seg + 1]!;
    const p0 = a.p;
    const p1 = a.out ?? a.p;
    const p2 = b.in ?? b.p;
    const p3 = b.p;

    const startStep = seg === 0 ? 0 : 1;
    for (let s = startStep; s <= subSteps; s++) {
      const pt = evalCubicBezier(p0, p1, p2, p3, s / subSteps);
      if (dense.length > 0) {
        const prev = dense[dense.length - 1]!;
        const d = Math.hypot(pt[0] - prev[0], pt[1] - prev[1]);
        cumLen.push(cumLen[cumLen.length - 1]! + d);
      }
      dense.push(pt);
    }
  }

  const totalLength = cumLen[cumLen.length - 1]!;
  if (totalLength === 0) {
    return [[nodes[0]!.p[0], nodes[0]!.p[1]]];
  }

  const sampleCount = Math.max(1, Math.round(totalLength / spacing));
  const actualStep = totalLength / sampleCount;
  const out: MapPoint[] = [dense[0]!];

  let cursor = 1;
  for (let i = 1; i < sampleCount; i++) {
    const targetDist = i * actualStep;
    while (cursor < cumLen.length - 1 && cumLen[cursor]! < targetDist) {
      cursor++;
    }
    const prevDist = cumLen[cursor - 1]!;
    const nextDist = cumLen[cursor]!;
    const span = nextDist - prevDist;
    const frac = span > 1e-9 ? (targetDist - prevDist) / span : 0;
    const a = dense[cursor - 1]!;
    const b = dense[cursor]!;
    out.push([a[0] + (b[0] - a[0]) * frac, a[1] + (b[1] - a[1]) * frac]);
  }
  out.push(dense[dense.length - 1]!);
  return out;
}

// ---------------------------------------------------------------------------
// Local -> World Transform Helpers for Rotated Buildings
// ---------------------------------------------------------------------------

interface LocalFrame {
  cx: number;
  cz: number;
  angle: number;
  cos: number;
  sin: number;
  isRotated: boolean;
}

function makeFrame(cx: number, cz: number, angle = 0): LocalFrame {
  const isRotated = Math.abs(angle % (Math.PI * 2)) > 1e-4;
  return {
    cx,
    cz,
    angle,
    cos: Math.cos(angle),
    sin: Math.sin(angle),
    isRotated,
  };
}

function toWorldXZ(frame: LocalFrame, lx: number, lz: number): MapPoint {
  if (!frame.isRotated) return [frame.cx + lx, frame.cz + lz];
  return [
    frame.cx + lx * frame.cos - lz * frame.sin,
    frame.cz + lx * frame.sin + lz * frame.cos,
  ];
}

/**
 * Emits either a single exact AABB (when unrotated) or tightly tiled AABBs covering a
 * rotated local box `[x0, x1] x [y0, y1] x [z0, z1]`.
 */
function emitLocalBox(
  out: Solid[],
  frame: LocalFrame,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
  finish: Finish,
  extra?: Partial<Omit<Solid, 'finish' | 'min' | 'max'>>,
): void {
  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  const minZ = Math.min(z0, z1);
  const maxZ = Math.max(z0, z1);
  if (maxX - minX < 1e-4 || maxY - minY < 1e-4 || maxZ - minZ < 1e-4) return;

  if (!frame.isRotated) {
    out.push({
      finish,
      min: [frame.cx + minX, minY, frame.cz + minZ],
      max: [frame.cx + maxX, maxY, frame.cz + maxZ],
      ...extra,
    });
    return;
  }

  const sx = maxX - minX;
  const sz = maxZ - minZ;

  // Thin wall segment: step along the long local axis with square-ish AABBs of thickness `thick`
  if (sx > sz * 2 || sz > sx * 2) {
    const alongX = sx >= sz;
    const len = alongX ? sx : sz;
    const thick = alongX ? sz : sx;
    const step = Math.max(0.25, Math.min(0.75, thick * 1.25));
    const count = Math.max(1, Math.ceil(len / step));
    const segLen = len / count;
    const half = Math.max(thick * 0.5, segLen * 0.55);

    const pStart = alongX
      ? toWorldXZ(frame, minX, (minZ + maxZ) * 0.5)
      : toWorldXZ(frame, (minX + maxX) * 0.5, minZ);
    const pEnd = alongX
      ? toWorldXZ(frame, maxX, (minZ + maxZ) * 0.5)
      : toWorldXZ(frame, (minX + maxX) * 0.5, maxZ);
    const sharedMap = extra?.map ?? { kind: 'line' as const, a: pStart, b: pEnd, width: thick };

    for (let i = 0; i < count; i++) {
      const mid = (i + 0.5) * segLen;
      const lx = alongX ? minX + mid : (minX + maxX) * 0.5;
      const lz = alongX ? (minZ + maxZ) * 0.5 : minZ + mid;
      const [wx, wz] = toWorldXZ(frame, lx, lz);
      out.push({
        finish,
        min: [wx - half, minY, wz - half],
        max: [wx + half, maxY, wz + half],
        ...extra,
        map: sharedMap,
      });
    }
    return;
  }

  // Broad slab / foundation: rasterize rotated rectangle into axis-aligned strips
  const c0 = toWorldXZ(frame, minX, minZ);
  const c1 = toWorldXZ(frame, maxX, minZ);
  const c2 = toWorldXZ(frame, maxX, maxZ);
  const c3 = toWorldXZ(frame, minX, maxZ);
  const wMinZ = Math.min(c0[1], c1[1], c2[1], c3[1]);
  const wMaxZ = Math.max(c0[1], c1[1], c2[1], c3[1]);
  const stripDepth = Math.max(0.4, Math.min(1.0, Math.min(sx, sz) * 0.25));
  const strips = Math.max(1, Math.ceil((wMaxZ - wMinZ) / stripDepth));
  const dz = (wMaxZ - wMinZ) / strips;
  const poly: MapPoint[] = [c0, c1, c2, c3];

  for (let s = 0; s < strips; s++) {
    const zLo = wMinZ + s * dz;
    const zHi = zLo + dz;
    const zMid = (zLo + zHi) * 0.5;

    let xLo = Infinity;
    let xHi = -Infinity;
    for (let e = 0; e < 4; e++) {
      const a = poly[e]!;
      const b = poly[(e + 1) % 4]!;
      if ((a[1] <= zMid && b[1] >= zMid) || (b[1] <= zMid && a[1] >= zMid)) {
        const dy = b[1] - a[1];
        if (Math.abs(dy) > 1e-6) {
          const t = (zMid - a[1]) / dy;
          if (t >= -1e-4 && t <= 1 + 1e-4) {
            const xHit = a[0] + (b[0] - a[0]) * t;
            if (xHit < xLo) xLo = xHit;
            if (xHit > xHi) xHi = xHit;
          }
        }
      }
    }
    if (xHi - xLo > 0.05) {
      out.push({
        finish,
        min: [xLo, minY, zLo],
        max: [xHi, maxY, zHi],
        ...extra,
      });
    }
  }
}

/**
 * Splits a floor slab `[minX, maxX] x [minZ, maxZ]` around rectangular stairwell holes
 * so bots and players can ascend through the floor.
 */
function subtractHoles(
  rect: { x0: number; x1: number; z0: number; z1: number },
  holes: readonly { x0: number; x1: number; z0: number; z1: number }[],
): Array<{ x0: number; x1: number; z0: number; z1: number }> {
  let rects = [rect];
  for (let h = 0; h < holes.length; h++) {
    const hole = holes[h]!;
    const next: Array<{ x0: number; x1: number; z0: number; z1: number }> = [];
    for (let r = 0; r < rects.length; r++) {
      const cur = rects[r]!;
      const ox0 = Math.max(cur.x0, hole.x0);
      const ox1 = Math.min(cur.x1, hole.x1);
      const oz0 = Math.max(cur.z0, hole.z0);
      const oz1 = Math.min(cur.z1, hole.z1);
      if (ox1 <= ox0 || oz1 <= oz0) {
        next.push(cur);
        continue;
      }
      // Left strip
      if (ox0 > cur.x0) next.push({ x0: cur.x0, x1: ox0, z0: cur.z0, z1: cur.z1 });
      // Right strip
      if (ox1 < cur.x1) next.push({ x0: ox1, x1: cur.x1, z0: cur.z0, z1: cur.z1 });
      // Bottom strip (between ox0 and ox1)
      if (oz0 > cur.z0) next.push({ x0: ox0, x1: ox1, z0: cur.z0, z1: oz0 });
      // Top strip (between ox0 and ox1)
      if (oz1 < cur.z1) next.push({ x0: ox0, x1: ox1, z0: oz1, z1: cur.z1 });
    }
    rects = next;
  }
  return rects;
}

/**
 * Emits a wall running along `side` on a single storey, punching out any `openings`
 * (doors and windows with optional breakable glass panes and sliding door mechanisms).
 */
function emitWallWithOpenings(
  solids: Solid[],
  mechanisms: MechanismDef[],
  frame: LocalFrame,
  side: CardinalSide,
  halfW: number,
  halfD: number,
  yBottom: number,
  yTop: number,
  wallThick: number,
  wallFinish: Finish,
  openings: readonly SketchOpening[],
): void {
  const alongX = side === 'north' || side === 'south';
  const spanMin = alongX ? -halfW : -halfD;
  const spanMax = alongX ? halfW : halfD;
  const fixedMin =
    side === 'north'
      ? -halfD
      : side === 'south'
        ? halfD - wallThick
        : side === 'west'
          ? -halfW
          : halfW - wallThick;
  const fixedMax = fixedMin + wallThick;

  const emitSeg = (
    u0: number,
    u1: number,
    v0: number,
    v1: number,
    finish: Finish,
    extra?: Partial<Omit<Solid, 'finish' | 'min' | 'max'>>,
  ): void => {
    if (alongX) {
      emitLocalBox(solids, frame, u0, v0, fixedMin, u1, v1, fixedMax, finish, extra);
    } else {
      emitLocalBox(solids, frame, fixedMin, v0, u0, fixedMax, v1, u1, finish, extra);
    }
  };

  if (openings.length === 0) {
    emitSeg(spanMin, spanMax, yBottom, yTop, wallFinish);
    return;
  }

  const sorted = [...openings].sort((a, b) => a.offset - b.offset);
  let cursor = spanMin;

  for (let i = 0; i < sorted.length; i++) {
    const op = sorted[i]!;
    const halfOp = op.width * 0.5;
    const opStart = Math.max(cursor, op.offset - halfOp);
    const opEnd = Math.min(spanMax, op.offset + halfOp);
    if (opEnd <= opStart) continue;

    // Solid pillar before opening
    if (opStart > cursor) {
      emitSeg(cursor, opStart, yBottom, yTop, wallFinish);
    }

    const sill = op.sill ?? (op.kind === 'window' ? 0.9 : 0);
    const opY0 = yBottom + Math.max(0, sill);
    const opY1 = Math.min(yTop, opY0 + op.height);

    // Below opening (sill)
    if (opY0 > yBottom) {
      emitSeg(opStart, opEnd, yBottom, opY0, wallFinish);
    }
    // Above opening (lintel)
    if (opY1 < yTop) {
      emitSeg(opStart, opEnd, opY1, yTop, wallFinish);
    }

    // Window glazing or door mechanism
    if (op.kind === 'window' && op.glass !== false && opY1 > opY0) {
      const glassThick = Math.min(0.08, wallThick * 0.35);
      const midFixed = (fixedMin + fixedMax) * 0.5;
      const gMin = midFixed - glassThick * 0.5;
      const gMax = midFixed + glassThick * 0.5;
      if (alongX) {
        emitLocalBox(solids, frame, opStart, opY0, gMin, opEnd, opY1, gMax, 'glass', {
          breakable: true,
        });
      } else {
        emitLocalBox(solids, frame, gMin, opY0, opStart, gMax, opY1, opEnd, 'glass', {
          breakable: true,
        });
      }
    } else if (op.kind === 'door' && op.mechanism !== false && !frame.isRotated) {
      const doorThick = Math.min(0.12, wallThick * 0.5);
      const midFixed = (fixedMin + fixedMax) * 0.5;
      mechanisms.push({
        kind: 'slidingDoor',
        finish: 'metal',
        axis: alongX ? 'x' : 'z',
        span: [
          (alongX ? frame.cx : frame.cz) + opStart,
          (alongX ? frame.cx : frame.cz) + opEnd,
        ],
        across: [
          (alongX ? frame.cz : frame.cx) + midFixed - doorThick * 0.5,
          (alongX ? frame.cz : frame.cx) + midFixed + doorThick * 0.5,
        ],
        y: [opY0, opY1],
        slide: 1,
      });
    }

    cursor = opEnd;
  }

  if (cursor < spanMax) {
    emitSeg(cursor, spanMax, yBottom, yTop, wallFinish);
  }
}

function resolveBuildingBaseY(
  building: SketchBuilding,
  terrain: TerrainData | undefined,
): { baseY: number; minGround: number; maxGround: number; corners: MapPoint[]; frame: LocalFrame } {
  const halfW = building.width * 0.5;
  const halfD = building.depth * 0.5;
  const frame = makeFrame(building.x, building.z, building.angle ?? 0);
  const corners: MapPoint[] = [
    toWorldXZ(frame, -halfW, -halfD),
    toWorldXZ(frame, halfW, -halfD),
    toWorldXZ(frame, halfW, halfD),
    toWorldXZ(frame, -halfW, halfD),
  ];

  let minGround = 0;
  let maxGround = 0;
  if (terrain) {
    minGround = Infinity;
    maxGround = -Infinity;
    const samples: MapPoint[] = [...corners, [building.x, building.z]];
    for (let i = 0; i < samples.length; i++) {
      const h = terrainHeight(terrain, samples[i]![0], samples[i]![1]);
      if (h < minGround) minGround = h;
      if (h > maxGround) maxGround = h;
    }
  }

  return {
    baseY: building.baseY ?? maxGround,
    minGround,
    maxGround,
    corners,
    frame,
  };
}

interface CompiledSkybridgePlan {
  readonly skybridge: SketchSkybridge;
  readonly alongX: boolean;
  readonly x0: number;
  readonly x1: number;
  readonly z0: number;
  readonly z1: number;
  readonly centerLine: number;
  readonly width: number;
  readonly deckTop: number;
  readonly floorHeight: number;
  readonly railingHeight: number;
  readonly finish: Finish;
}

function planSkybridges(
  buildings: readonly SketchBuilding[],
  skybridges: readonly SketchSkybridge[],
  terrain: TerrainData | undefined,
): {
  plans: CompiledSkybridgePlan[];
  extraOpeningsByBuilding: Map<number, SketchOpening[]>;
} {
  const byId = new Map<string, number>();
  const resolved = buildings.map((b, idx) => {
    if (b.id) byId.set(b.id, idx);
    return resolveBuildingBaseY(b, terrain);
  });

  const plans: CompiledSkybridgePlan[] = [];
  const extraOpeningsByBuilding = new Map<number, SketchOpening[]>();
  const pushOpening = (bIdx: number, opening: SketchOpening): void => {
    let list = extraOpeningsByBuilding.get(bIdx);
    if (!list) {
      list = [];
      extraOpeningsByBuilding.set(bIdx, list);
    }
    list.push(opening);
  };

  for (let i = 0; i < skybridges.length; i++) {
    const sb = skybridges[i]!;
    const fromIdx = byId.get(sb.fromBuilding);
    const toIdx = byId.get(sb.toBuilding);
    if (fromIdx === undefined || toIdx === undefined || fromIdx === toIdx) continue;

    const fromB = buildings[fromIdx]!;
    const toB = buildings[toIdx]!;
    const fromRes = resolved[fromIdx]!;
    const toRes = resolved[toIdx]!;
    if (fromRes.frame.isRotated || toRes.frame.isRotated) continue;

    const fromHalfW = fromB.width * 0.5;
    const fromHalfD = fromB.depth * 0.5;
    const toHalfW = toB.width * 0.5;
    const toHalfD = toB.depth * 0.5;

    const ax0 = fromB.x - fromHalfW;
    const ax1 = fromB.x + fromHalfW;
    const az0 = fromB.z - fromHalfD;
    const az1 = fromB.z + fromHalfD;

    const bx0 = toB.x - toHalfW;
    const bx1 = toB.x + toHalfW;
    const bz0 = toB.z - toHalfD;
    const bz1 = toB.z + toHalfD;

    const gapEast = bx0 - ax1;
    const gapWest = ax0 - bx1;
    const gapSouth = bz0 - az1;
    const gapNorth = az0 - bz1;

    const overlapZ0 = Math.max(az0, bz0);
    const overlapZ1 = Math.min(az1, bz1);
    const overlapZ = overlapZ1 - overlapZ0;

    const overlapX0 = Math.max(ax0, bx0);
    const overlapX1 = Math.min(ax1, bx1);
    const overlapX = overlapX1 - overlapX0;

    const fromFloorH = fromB.floorHeight ?? 3.2;
    const toFloorH = toB.floorHeight ?? 3.2;
    const fromFloors = Math.max(1, Math.floor(fromB.floors));
    const toFloors = Math.max(1, Math.floor(toB.floors));
    const floorIdx = Math.max(1, Math.floor(sb.floor));
    const deckTop = fromRes.baseY + floorIdx * fromFloorH;
    const toFloorIdx = Math.round((deckTop - toRes.baseY) / toFloorH);

    const requestedWidth = Math.max(1.2, sb.width ?? 2.6);
    const railingHeight = sb.railingHeight ?? 1.05;
    const finish: Finish = sb.finish ?? 'concrete';

    const canBridgeX = (gapEast > 0.05 || gapWest > 0.05) && overlapZ > 0.8;
    const canBridgeZ = (gapSouth > 0.05 || gapNorth > 0.05) && overlapX > 0.8;
    if (!canBridgeX && !canBridgeZ) continue;

    // Prefer the axis with a clear separation gap
    const useX = canBridgeX && (!canBridgeZ || Math.max(gapEast, gapWest) >= Math.max(gapSouth, gapNorth));

    if (useX) {
      const bIsEast = gapEast > 0.05;
      const westIdx = bIsEast ? fromIdx : toIdx;
      const eastIdx = bIsEast ? toIdx : fromIdx;
      const westB = buildings[westIdx]!;
      const eastB = buildings[eastIdx]!;

      const bridgeW = Math.min(requestedWidth, Math.max(1.2, overlapZ - 0.4));
      const centerZ = (overlapZ0 + overlapZ1) * 0.5;
      const x0 = westB.x + westB.width * 0.5;
      const x1 = eastB.x - eastB.width * 0.5;
      const z0 = centerZ - bridgeW * 0.5;
      const z1 = centerZ + bridgeW * 0.5;

      const westFloor = westIdx === fromIdx ? floorIdx : toFloorIdx;
      const eastFloor = eastIdx === fromIdx ? floorIdx : toFloorIdx;
      const westFloors = westIdx === fromIdx ? fromFloors : toFloors;
      const eastFloors = eastIdx === fromIdx ? fromFloors : toFloors;
      const westFloorH = westIdx === fromIdx ? fromFloorH : toFloorH;
      const eastFloorH = eastIdx === fromIdx ? fromFloorH : toFloorH;

      if (westFloor >= 0 && westFloor < westFloors) {
        pushOpening(westIdx, {
          wall: 'east',
          floor: westFloor,
          offset: centerZ - westB.z,
          width: bridgeW,
          height: Math.min(2.6, westFloorH - 0.2),
          sill: 0,
          kind: 'door',
          mechanism: false,
        });
      }
      if (eastFloor >= 0 && eastFloor < eastFloors) {
        pushOpening(eastIdx, {
          wall: 'west',
          floor: eastFloor,
          offset: centerZ - eastB.z,
          width: bridgeW,
          height: Math.min(2.6, eastFloorH - 0.2),
          sill: 0,
          kind: 'door',
          mechanism: false,
        });
      }

      plans.push({
        skybridge: sb,
        alongX: true,
        x0,
        x1,
        z0,
        z1,
        centerLine: centerZ,
        width: bridgeW,
        deckTop,
        floorHeight: fromFloorH,
        railingHeight,
        finish,
      });
    } else {
      const bIsSouth = gapSouth > 0.05;
      const northIdx = bIsSouth ? fromIdx : toIdx;
      const southIdx = bIsSouth ? toIdx : fromIdx;
      const northB = buildings[northIdx]!;
      const southB = buildings[southIdx]!;

      const bridgeW = Math.min(requestedWidth, Math.max(1.2, overlapX - 0.4));
      const centerX = (overlapX0 + overlapX1) * 0.5;
      const z0 = northB.z + northB.depth * 0.5;
      const z1 = southB.z - southB.depth * 0.5;
      const x0 = centerX - bridgeW * 0.5;
      const x1 = centerX + bridgeW * 0.5;

      const northFloor = northIdx === fromIdx ? floorIdx : toFloorIdx;
      const southFloor = southIdx === fromIdx ? floorIdx : toFloorIdx;
      const northFloors = northIdx === fromIdx ? fromFloors : toFloors;
      const southFloors = southIdx === fromIdx ? fromFloors : toFloors;
      const northFloorH = northIdx === fromIdx ? fromFloorH : toFloorH;
      const southFloorH = southIdx === fromIdx ? fromFloorH : toFloorH;

      if (northFloor >= 0 && northFloor < northFloors) {
        pushOpening(northIdx, {
          wall: 'south',
          floor: northFloor,
          offset: centerX - northB.x,
          width: bridgeW,
          height: Math.min(2.6, northFloorH - 0.2),
          sill: 0,
          kind: 'door',
          mechanism: false,
        });
      }
      if (southFloor >= 0 && southFloor < southFloors) {
        pushOpening(southIdx, {
          wall: 'north',
          floor: southFloor,
          offset: centerX - southB.x,
          width: bridgeW,
          height: Math.min(2.6, southFloorH - 0.2),
          sill: 0,
          kind: 'door',
          mechanism: false,
        });
      }

      plans.push({
        skybridge: sb,
        alongX: false,
        x0,
        x1,
        z0,
        z1,
        centerLine: centerX,
        width: bridgeW,
        deckTop,
        floorHeight: fromFloorH,
        railingHeight,
        finish,
      });
    }
  }

  return { plans, extraOpeningsByBuilding };
}

function compileBuilding(
  building: SketchBuilding,
  terrain: TerrainData | undefined,
  solids: Solid[],
  mechanisms: MechanismDef[],
  ladders: LadderDef[],
  mapFloors: MapFloor[],
  mapGround: MapGround[],
  places: PlaceArea[],
  extraOpenings: readonly SketchOpening[] = [],
): void {
  const floors = Math.max(1, Math.floor(building.floors));
  const floorH = building.floorHeight ?? 3.2;
  const wallThick = building.wallThickness ?? 0.3;
  const slabThick = building.slabThickness ?? 0.25;
  const wallFinish: Finish = building.wallFinish ?? 'whiteWall';
  const floorFinish: Finish = building.floorFinish ?? 'floor';
  const roofFinish: Finish = building.roofFinish ?? 'concrete';
  const halfW = building.width * 0.5;
  const halfD = building.depth * 0.5;
  const { baseY, minGround, corners, frame } = resolveBuildingBaseY(building, terrain);

  // Auto-foundation down to lowest corner ground (so building never floats on hills)
  const foundationBottom = Math.min(minGround - 0.5, baseY - slabThick);
  if (baseY > foundationBottom + 1e-3) {
    emitLocalBox(
      solids,
      frame,
      -halfW,
      foundationBottom,
      -halfD,
      halfW,
      baseY,
      halfD,
      'concrete',
      { map: { kind: 'none' } },
    );
  }

  // Record building footprint on minimap & named place
  mapGround.push({ kind: 'building', points: corners });
  const worldMinX = Math.min(corners[0]![0], corners[1]![0], corners[2]![0], corners[3]![0]);
  const worldMaxX = Math.max(corners[0]![0], corners[1]![0], corners[2]![0], corners[3]![0]);
  const worldMinZ = Math.min(corners[0]![1], corners[1]![1], corners[2]![1], corners[3]![1]);
  const worldMaxZ = Math.max(corners[0]![1], corners[1]![1], corners[2]![1], corners[3]![1]);
  if (building.id) {
    places.push({
      name: building.id,
      x: [worldMinX, worldMaxX],
      z: [worldMinZ, worldMaxZ],
      y: [baseY, baseY + floors * floorH],
    });
  }

  const shafts = building.shafts ?? [];
  const baseOpenings = building.openings ?? [];
  // Filter out user openings that directly overlap an auto-generated skybridge doorway on the same wall & floor
  const filteredBaseOpenings =
    extraOpenings.length === 0
      ? baseOpenings
      : baseOpenings.filter(
          (op) =>
            !extraOpenings.some(
              (ex) =>
                ex.wall === op.wall &&
                ex.floor === op.floor &&
                Math.abs(ex.offset - op.offset) < (ex.width + op.width) * 0.5,
            ),
        );
  const openings: readonly SketchOpening[] =
    extraOpenings.length === 0 ? filteredBaseOpenings : [...filteredBaseOpenings, ...extraOpenings];
  const rooms = building.rooms ?? [];

  // Emit each storey's floor slab (with shaft holes on upper storeys), walls, and room partitions
  for (let f = 0; f < floors; f++) {
    const floorY = baseY + f * floorH;
    const ceilY = floorY + floorH;

    // Upper floor slab with stairwell/lift cutouts
    if (f > 0) {
      const holes: Array<{ x0: number; x1: number; z0: number; z1: number }> = [];
      for (let s = 0; s < shafts.length; s++) {
        const sh = shafts[s]!;
        if (sh.fromFloor < f && sh.toFloor >= f) {
          holes.push({
            x0: sh.x - sh.width * 0.5,
            x1: sh.x + sh.width * 0.5,
            z0: sh.z - sh.depth * 0.5,
            z1: sh.z + sh.depth * 0.5,
          });
        }
      }
      const slabRects = subtractHoles(
        { x0: -halfW, x1: halfW, z0: -halfD, z1: halfD },
        holes,
      );
      for (let r = 0; r < slabRects.length; r++) {
        const rect = slabRects[r]!;
        emitLocalBox(
          solids,
          frame,
          rect.x0,
          floorY - slabThick,
          rect.z0,
          rect.x1,
          floorY,
          rect.z1,
          floorFinish,
        );
      }
    }

    // Exterior walls with openings
    const sides: readonly CardinalSide[] = ['north', 'south', 'east', 'west'];
    for (let s = 0; s < sides.length; s++) {
      const side = sides[s]!;
      const sideOpenings = openings.filter((o) => o.floor === f && o.wall === side);
      emitWallWithOpenings(
        solids,
        mechanisms,
        frame,
        side,
        halfW,
        halfD,
        floorY,
        ceilY,
        wallThick,
        wallFinish,
        sideOpenings,
      );
    }

    // Interior room partition walls
    for (let r = 0; r < rooms.length; r++) {
      const room = rooms[r]!;
      if (room.floor !== f) continue;
      const roomWalls = room.walls ?? [];
      const doorW = room.doorWidth ?? 1.2;
      const partThick = Math.min(0.2, wallThick);

      for (let w = 0; w < roomWalls.length; w++) {
        const side = roomWalls[w]!;
        const hasDoor = room.doorWall === side;
        const alongX = side === 'north' || side === 'south';
        const rx0 = room.x[0];
        const rx1 = room.x[1];
        const rz0 = room.z[0];
        const rz1 = room.z[1];

        const span0 = alongX ? rx0 : rz0;
        const span1 = alongX ? rx1 : rz1;
        const fixedPos =
          side === 'north' ? rz0 : side === 'south' ? rz1 - partThick : side === 'west' ? rx0 : rx1 - partThick;

        if (!hasDoor || span1 - span0 <= doorW + 0.2) {
          if (alongX) {
            emitLocalBox(solids, frame, rx0, floorY, fixedPos, rx1, ceilY, fixedPos + partThick, wallFinish);
          } else {
            emitLocalBox(solids, frame, fixedPos, floorY, rz0, fixedPos + partThick, ceilY, rz1, wallFinish);
          }
        } else {
          const mid = (span0 + span1) * 0.5;
          const d0 = mid - doorW * 0.5;
          const d1 = mid + doorW * 0.5;
          const doorTop = Math.min(ceilY, floorY + 2.2);
          if (alongX) {
            emitLocalBox(solids, frame, span0, floorY, fixedPos, d0, ceilY, fixedPos + partThick, wallFinish);
            emitLocalBox(solids, frame, d1, floorY, fixedPos, span1, ceilY, fixedPos + partThick, wallFinish);
            if (doorTop < ceilY) {
              emitLocalBox(solids, frame, d0, doorTop, fixedPos, d1, ceilY, fixedPos + partThick, wallFinish);
            }
          } else {
            emitLocalBox(solids, frame, fixedPos, floorY, span0, fixedPos + partThick, ceilY, d0, wallFinish);
            emitLocalBox(solids, frame, fixedPos, floorY, d1, fixedPos + partThick, ceilY, span1, wallFinish);
            if (doorTop < ceilY) {
              emitLocalBox(solids, frame, fixedPos, doorTop, d0, fixedPos + partThick, ceilY, d1, wallFinish);
            }
          }
        }
      }

      if (room.name) {
        const rc0 = toWorldXZ(frame, room.x[0], room.z[0]);
        const rc1 = toWorldXZ(frame, room.x[1], room.z[1]);
        places.push({
          name: room.name,
          x: [Math.min(rc0[0], rc1[0]), Math.max(rc0[0], rc1[0])],
          z: [Math.min(rc0[1], rc1[1]), Math.max(rc0[1], rc1[1])],
          y: [floorY, ceilY],
        });
      }
    }

    mapFloors.push({
      area: corners,
      y: [floorY, ceilY],
    });
  }

  // Roof slab (with any shafts that reach the roof level cut out)
  if (building.roof !== false) {
    const roofY = baseY + floors * floorH;
    const roofHoles: Array<{ x0: number; x1: number; z0: number; z1: number }> = [];
    for (let s = 0; s < shafts.length; s++) {
      const sh = shafts[s]!;
      if (sh.toFloor >= floors) {
        roofHoles.push({
          x0: sh.x - sh.width * 0.5,
          x1: sh.x + sh.width * 0.5,
          z0: sh.z - sh.depth * 0.5,
          z1: sh.z + sh.depth * 0.5,
        });
      }
    }
    const roofRects = subtractHoles(
      { x0: -halfW, x1: halfW, z0: -halfD, z1: halfD },
      roofHoles,
    );
    for (let r = 0; r < roofRects.length; r++) {
      const rect = roofRects[r]!;
      emitLocalBox(solids, frame, rect.x0, roofY - slabThick, rect.z0, rect.x1, roofY, rect.z1, roofFinish);
    }
  }

  // Vertical shafts: stairs, ladders, lifts
  for (let s = 0; s < shafts.length; s++) {
    const sh = shafts[s]!;
    const fromF = Math.max(0, Math.floor(sh.fromFloor));
    const toF = Math.max(fromF + 1, Math.floor(sh.toFloor));

    if (sh.kind === 'stairs') {
      const dir = sh.direction ?? 'north';
      for (let f = fromF; f < toF; f++) {
        const y0 = baseY + f * floorH;
        const y1 = y0 + floorH;
        const stepCount = Math.max(8, Math.ceil(floorH / 0.2));
        const rise = floorH / stepCount;

        const sx0 = sh.x - sh.width * 0.5;
        const sx1 = sh.x + sh.width * 0.5;
        const sz0 = sh.z - sh.depth * 0.5;
        const sz1 = sh.z + sh.depth * 0.5;

        for (let k = 0; k < stepCount; k++) {
          const t0 = k / stepCount;
          const t1 = (k + 1) / stepCount;
          const stepTop = y0 + (k + 1) * rise;
          const stepBot = Math.max(y0, stepTop - rise - 0.05);

          let bx0 = sx0;
          let bx1 = sx1;
          let bz0 = sz0;
          let bz1 = sz1;

          if (dir === 'south') {
            bz0 = sz0 + t0 * sh.depth;
            bz1 = sz0 + t1 * sh.depth;
          } else if (dir === 'north') {
            bz1 = sz1 - t0 * sh.depth;
            bz0 = sz1 - t1 * sh.depth;
          } else if (dir === 'east') {
            bx0 = sx0 + t0 * sh.width;
            bx1 = sx0 + t1 * sh.width;
          } else {
            bx1 = sx1 - t0 * sh.width;
            bx0 = sx1 - t1 * sh.width;
          }

          emitLocalBox(solids, frame, bx0, stepBot, bz0, bx1, stepTop, bz1, floorFinish, {
            map: { kind: 'flight' },
          });
        }
      }
    } else if (sh.kind === 'ladder') {
      const [wx, wz] = toWorldXZ(frame, sh.x, sh.z);
      const baseDirYaw =
        sh.direction === 'east'
          ? Math.PI * 0.5
          : sh.direction === 'south'
            ? 0
            : sh.direction === 'west'
              ? -Math.PI * 0.5
              : Math.PI;
      ladders.push({
        p: [wx, baseY + fromF * floorH, wz],
        yaw: baseDirYaw + frame.angle,
        height: (toF - fromF) * floorH,
        width: sh.width,
      });
    } else if (sh.kind === 'lift') {
      const stops: number[] = [];
      for (let f = fromF; f <= toF; f++) {
        stops.push(baseY + f * floorH);
      }
      const [wx, wz] = toWorldXZ(frame, sh.x, sh.z);
      mechanisms.push({
        kind: 'lift',
        x: [wx - sh.width * 0.5, wx + sh.width * 0.5],
        z: [wz - sh.depth * 0.5, wz + sh.depth * 0.5],
        stops,
        phase: 0,
        finish: 'metal',
      });
    }
  }
}

/**
 * Compiles a high-level `LevelSketch` (terrain control points, rotated multi-floor
 * buildings, cubic Bezier roads) into a complete plain-data `LevelData` with a
 * ready-to-use `BoxIndex`.
 */
export function compileLevelSketch(sketch: LevelSketch): LevelData {
  const depth = sketch.depth ?? sketch.size;
  const playArea: Area = sketch.playArea ?? {
    x: [-sketch.size * 0.5, sketch.size * 0.5],
    z: [-depth * 0.5, depth * 0.5],
  };

  let terrain: TerrainData | undefined;
  if (sketch.terrain) {
    terrain = buildTerrain({
      width: sketch.size,
      depth,
      spacing: sketch.terrain.spacing,
      baseHeight: sketch.terrain.baseHeight ?? 0,
      controlPoints: sketch.terrain.controlPoints,
    });
  }

  const solids: Solid[] = [];
  const mechanisms: MechanismDef[] = [...(sketch.mechanisms ?? [])];
  const ladders: LadderDef[] = [...(sketch.ladders ?? [])];
  const mapFloors: MapFloor[] = [];
  const mapGround: MapGround[] = [];
  const places: PlaceArea[] = [];

  // Plan skybridges first so connecting building walls receive open doorways automatically
  const buildings = sketch.buildings ?? [];
  const skybridges = sketch.skybridges ?? [];
  const { plans: skybridgePlans, extraOpeningsByBuilding } = planSkybridges(
    buildings,
    skybridges,
    terrain,
  );

  for (let i = 0; i < buildings.length; i++) {
    compileBuilding(
      buildings[i]!,
      terrain,
      solids,
      mechanisms,
      ladders,
      mapFloors,
      mapGround,
      places,
      extraOpeningsByBuilding.get(i) ?? [],
    );
  }

  // Emit skybridge decks, safety railings, and minimap/place descriptors
  for (let i = 0; i < skybridgePlans.length; i++) {
    const plan = skybridgePlans[i]!;
    const deckThick = 0.25;
    const pad = 0.04;
    const dx0 = plan.alongX ? plan.x0 - pad : plan.x0;
    const dx1 = plan.alongX ? plan.x1 + pad : plan.x1;
    const dz0 = plan.alongX ? plan.z0 : plan.z0 - pad;
    const dz1 = plan.alongX ? plan.z1 : plan.z1 + pad;

    // Horizontal bridge deck
    solids.push({
      finish: plan.finish,
      min: [dx0, plan.deckTop - deckThick, dz0],
      max: [dx1, plan.deckTop, dz1],
    });

    // Side safety railings (glass keeps sightlines open while stopping accidental falls)
    if (plan.railingHeight > 0.02) {
      const railThick = 0.12;
      const railTop = plan.deckTop + plan.railingHeight;
      if (plan.alongX) {
        solids.push(
          {
            finish: 'glass',
            min: [plan.x0, plan.deckTop, plan.z0],
            max: [plan.x1, railTop, plan.z0 + railThick],
          },
          {
            finish: 'glass',
            min: [plan.x0, plan.deckTop, plan.z1 - railThick],
            max: [plan.x1, railTop, plan.z1],
          },
        );
      } else {
        solids.push(
          {
            finish: 'glass',
            min: [plan.x0, plan.deckTop, plan.z0],
            max: [plan.x0 + railThick, railTop, plan.z1],
          },
          {
            finish: 'glass',
            min: [plan.x1 - railThick, plan.deckTop, plan.z0],
            max: [plan.x1, railTop, plan.z1],
          },
        );
      }
    }

    const corners: MapPoint[] = [
      [plan.x0, plan.z0],
      [plan.x1, plan.z0],
      [plan.x1, plan.z1],
      [plan.x0, plan.z1],
    ];
    mapFloors.push({
      area: corners,
      y: [plan.deckTop, plan.deckTop + plan.floorHeight],
    });
    mapGround.push({
      kind: 'walk',
      points: plan.alongX
        ? [
            [plan.x0, plan.centerLine],
            [plan.x1, plan.centerLine],
          ]
        : [
            [plan.centerLine, plan.z0],
            [plan.centerLine, plan.z1],
          ],
      width: plan.width,
    });
    places.push({
      name:
        plan.skybridge.id ??
        `skybridge:${plan.skybridge.fromBuilding}:${plan.skybridge.toBuilding}:f${plan.skybridge.floor}`,
      x: [plan.x0, plan.x1],
      z: [plan.z0, plan.z1],
      y: [plan.deckTop, plan.deckTop + plan.floorHeight],
    });
  }

  const roads = sketch.roads ?? [];
  for (let i = 0; i < roads.length; i++) {
    const road = roads[i]!;
    const points = sampleCubicBezierRoad(road);
    if (points.length === 0) continue;
    mapGround.push({
      kind: road.kind ?? 'road',
      points,
      width: road.width,
    });

    if (road.emitSolids && points.length >= 2) {
      const halfRoad = road.width * 0.5;
      const finish: Finish = road.finish ?? 'asphalt';
      for (let p = 0; p < points.length - 1; p++) {
        const a = points[p]!;
        const b = points[p + 1]!;
        const mx = (a[0] + b[0]) * 0.5;
        const mz = (a[1] + b[1]) * 0.5;
        const y = terrain ? terrainHeight(terrain, mx, mz) : 0;
        const minX = Math.min(a[0], b[0]) - halfRoad;
        const maxX = Math.max(a[0], b[0]) + halfRoad;
        const minZ = Math.min(a[1], b[1]) - halfRoad;
        const maxZ = Math.max(a[1], b[1]) + halfRoad;
        solids.push({
          finish,
          min: [minX, y - 0.1, minZ],
          max: [maxX, y + 0.02, maxZ],
          terrain: true,
          map: { kind: 'none' },
        });
      }
    }
  }

  const boxIndex = buildLevelBoxIndex(solids, sketch.boxIndexCellSize ?? 4);

  return {
    id: sketch.id,
    size: sketch.size,
    depth,
    playArea,
    terrain,
    solids,
    mechanisms,
    ladders,
    spawns: sketch.spawns ? [...sketch.spawns] : [[0, terrain ? terrainHeight(terrain, 0, 0) : 0, 0]],
    pickups: sketch.pickups ? [...sketch.pickups] : [],
    places,
    mapFloors,
    mapGround,
    tileLayers: sketch.tileLayers ? [...sketch.tileLayers] : undefined,
    boxIndex,
  };
}

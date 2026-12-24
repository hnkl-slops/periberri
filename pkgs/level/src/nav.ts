/**
 * Bakeable 2D & 3D Tactical Navigation (`@periberri/level`).
 *
 * - Builds outdoor terrain walkability grids, flat 3D / multi-floor indoor grids
 *   (linked by stairs, ladders, and doorways), and 2D tilemap navigation grids.
 * - Extracts tactical Cover spots (wall-backed cells) and sniper/overwatch Perches
 *   (elevated roof/ledge/window cells with sightlines).
 * - Binary encodes/decodes via `@periberri/net` so `@periberri/builder` can bake `.pak`
 *   navigation data offline with zero runtime startup delay.
 * - Provides pooled zero-allocation A* pathfinding (`findPath`), live LOS-checked
 *   `findCover` & `findPerches`, and dynamic `markBoxBroken` flag updates.
 */

import { BoxIndex } from '@periberri/core';
import {
  Reader,
  Writer,
  computeShapeHash,
  makeMagic,
  packEnvelope,
  unpackEnvelope,
} from '@periberri/net';
import { rayTerrain, terrainHeight } from './terrain.ts';
import {
  TileFlag,
  buildLevelBoxIndex,
  type LevelData,
  type Solid,
  type TerrainData,
  type Vec3Tuple,
} from './types.ts';

export const PNAV_MAGIC = makeMagic('PNAV');
export const BAKED_NAV_VERSION = 1;
const BAKED_NAV_SHAPE = 'BakedNav:v1{grids,nodes,links,cover,perches,breakable}';

/** Bit flags stored per node in `BakedNav.nodeFlags`. */
export const NavNodeFlag = {
  Reachable: 1 << 0,
  Indoor: 1 << 1,
  Cover: 1 << 2,
  Perch: 1 << 3,
} as const;

export type NavLinkKind = 'stairs' | 'ladder' | 'doorway' | 'breakable';

export const NAV_LINK_KIND_TO_CODE: Record<NavLinkKind, number> = {
  stairs: 0,
  ladder: 1,
  doorway: 2,
  breakable: 3,
};

const CODE_TO_NAV_LINK_KIND: Record<number, NavLinkKind> = {
  0: 'stairs',
  1: 'ladder',
  2: 'doorway',
  3: 'breakable',
};

export interface NavGridDesc {
  readonly cellSize: number;
  readonly x0: number;
  readonly z0: number;
  readonly cols: number;
  readonly rows: number;
  readonly isTerrain: boolean;
  readonly isIndoor: boolean;
  readonly levels: readonly number[];
  /** Per-level cell -> global nodeId lookup (`-1` if unwalkable). */
  readonly nodeAt: readonly Int32Array[];
}

export interface NavLink {
  readonly from: number;
  readonly to: number;
  readonly cost: number;
  readonly kind: NavLinkKind;
  readonly via: readonly Vec3Tuple[];
  /** If `>= 0`, this link is blocked until `brokenBoxes[gateBoxIdx] === 1`. */
  readonly gateBoxIdx: number;
}

export interface CoverSpot {
  readonly node: number;
  readonly p: Vec3Tuple;
  /** Unit XZ direction pointing toward the backing wall. */
  readonly wallNormal: readonly [number, number];
  /** Distance from node center to backing wall surface. */
  readonly wallDist: number;
}

export interface ScoredCoverSpot extends CoverSpot {
  readonly distance: number;
  readonly threatDistance: number;
  readonly score: number;
}

export interface PerchSpot {
  readonly node: number;
  readonly p: Vec3Tuple;
  readonly view: Vec3Tuple;
  readonly elevation: number;
  readonly kind: 'roof' | 'window' | 'ledge';
}

export interface BakeNavOptions {
  /** Cell size for flat / indoor grids (default `1.0`). */
  readonly cellSize?: number;
  /** Cell size for outdoor terrain grids (default `2.0`). */
  readonly terrainCellSize?: number;
  /** Agent cylinder radius (default `0.35`). */
  readonly agentRadius?: number;
  /** Agent height (default `1.7`). */
  readonly agentHeight?: number;
  /** Maximum climbable step height (default `0.35`). */
  readonly stepHeight?: number;
  /** Maximum terrain height step between adjacent outdoor cells (default `1.2`). */
  readonly maxTerrainRise?: number;
  /** Minimum area (m^2) of a horizontal slab to become a walkable floor level (default `4`). */
  readonly minFloorArea?: number;
  /** Minimum elevation above ground for a roof/ledge/window perch (default `2.5`). */
  readonly perchMinElevation?: number;
  /** Maximum wall distance for a cover spot (default `1.5`). */
  readonly coverWallDist?: number;
}

interface AStarWorkspace {
  reached: Uint32Array;
  settled: Uint32Array;
  stamp: number;
  gCost: Float64Array;
  towardsGoal: Int32Array;
  towardsLink: Int32Array;
  heap: Int32Array;
  priority: Float64Array;
  size: number;
}

/**
 * Baked 2D/3D tactical navigation graph with pooled A* scratch buffers,
 * pre-extracted cover spots and perches, and dynamic breakable-box tracking.
 */
export class BakedNav {
  readonly is2D: boolean;
  readonly grids: readonly NavGridDesc[];
  readonly nodeCount: number;
  readonly nodeX: Float32Array;
  readonly nodeY: Float32Array;
  readonly nodeZ: Float32Array;
  readonly nodeGrid: Uint16Array;
  readonly nodeLevel: Uint16Array;
  readonly nodeCell: Int32Array;
  readonly nodeFlags: Uint8Array;
  /** 4-bit cardinal walkability mask on same grid/level: bit0=+X, bit1=-X, bit2=+Z, bit3=-Z. */
  readonly openMask: Uint8Array;

  /** Off-mesh links (stairs, ladders, doorways, breakable gates) sorted by `from`. */
  readonly links: readonly NavLink[];
  /** CSR start offset into `links` for each node. */
  readonly linkStart: Int32Array;
  /** CSR link count for each node. */
  readonly linkCount: Uint16Array;

  readonly coverSpots: readonly CoverSpot[];
  readonly perches: readonly PerchSpot[];

  /** Dynamic broken state per box index (`1` = broken/open). */
  brokenBoxes: Uint8Array;
  /** Optional terrain reference for terrain LOS occlusion in `findCover` / `findPerches`. */
  terrain?: TerrainData;
  /** Optional bound `BoxIndex` updated automatically by `markBoxBroken`. */
  boundBoxIndex?: BoxIndex;

  /** Lazily allocated pooled A* workspace (zero per-query allocations). */
  _search: AStarWorkspace | null = null;

  constructor(init: {
    is2D: boolean;
    grids: readonly NavGridDesc[];
    nodeCount: number;
    nodeX: Float32Array;
    nodeY: Float32Array;
    nodeZ: Float32Array;
    nodeGrid: Uint16Array;
    nodeLevel: Uint16Array;
    nodeCell: Int32Array;
    nodeFlags: Uint8Array;
    openMask: Uint8Array;
    links: readonly NavLink[];
    coverSpots: readonly CoverSpot[];
    perches: readonly PerchSpot[];
    boxCount: number;
    terrain?: TerrainData;
    boundBoxIndex?: BoxIndex;
  }) {
    this.is2D = init.is2D;
    this.grids = init.grids;
    this.nodeCount = init.nodeCount;
    this.nodeX = init.nodeX;
    this.nodeY = init.nodeY;
    this.nodeZ = init.nodeZ;
    this.nodeGrid = init.nodeGrid;
    this.nodeLevel = init.nodeLevel;
    this.nodeCell = init.nodeCell;
    this.nodeFlags = init.nodeFlags;
    this.openMask = init.openMask;
    this.coverSpots = init.coverSpots;
    this.perches = init.perches;
    this.brokenBoxes = new Uint8Array(Math.max(16, init.boxCount));
    this.terrain = init.terrain;
    this.boundBoxIndex = init.boundBoxIndex;

    // Sort links by `from` and build CSR index for O(1) zero-alloc iteration
    const sorted = [...init.links].sort((a, b) => a.from - b.from || a.to - b.to);
    this.links = sorted;
    const linkStart = new Int32Array(init.nodeCount);
    const linkCount = new Uint16Array(init.nodeCount);
    for (let i = 0; i < sorted.length; i++) {
      const from = sorted[i]!.from;
      if (from >= 0 && from < init.nodeCount) {
        linkCount[from] = linkCount[from]! + 1;
      }
    }
    let cursor = 0;
    for (let n = 0; n < init.nodeCount; n++) {
      linkStart[n] = cursor;
      cursor += linkCount[n]!;
    }
    this.linkStart = linkStart;
    this.linkCount = linkCount;
  }

  /**
   * Marks box `boxIdx` as broken: updates `brokenBoxes[boxIdx] = 1`, removes it from
   * `boxIndex` (or `boundBoxIndex`), and marks nodes reachable through newly opened gates.
   */
  markBoxBroken(boxIdx: number, boxIndex?: BoxIndex): void {
    if (boxIdx < 0) return;
    if (boxIdx >= this.brokenBoxes.length) {
      const next = new Uint8Array(Math.max(boxIdx + 1, this.brokenBoxes.length * 2));
      next.set(this.brokenBoxes, 0);
      this.brokenBoxes = next;
    }
    this.brokenBoxes[boxIdx] = 1;
    const idx = boxIndex ?? this.boundBoxIndex;
    if (idx && boxIdx < idx.removed.length) {
      idx.remove(boxIdx);
    }

    // Flood reachability from any reachable endpoint of newly unlocked links
    const queue: number[] = [];
    for (let i = 0; i < this.links.length; i++) {
      const link = this.links[i]!;
      if (link.gateBoxIdx !== boxIdx) continue;
      if ((this.nodeFlags[link.from]! & NavNodeFlag.Reachable) !== 0 &&
          (this.nodeFlags[link.to]! & NavNodeFlag.Reachable) === 0) {
        this.nodeFlags[link.to] = this.nodeFlags[link.to]! | NavNodeFlag.Reachable;
        queue.push(link.to);
      }
    }
    if (queue.length > 0) {
      floodReachable(this, queue);
    }
  }

  isBoxBroken(boxIdx: number): boolean {
    return boxIdx >= 0 && boxIdx < this.brokenBoxes.length && this.brokenBoxes[boxIdx] === 1;
  }
}

/**
 * Dynamic breakable-box update helper: marks `boxIdx` broken on both `nav` and `boxIndex`.
 */
export function markBoxBroken(nav: BakedNav, boxIndex: BoxIndex, boxIdx: number): void {
  nav.markBoxBroken(boxIdx, boxIndex);
}

// ---------------------------------------------------------------------------
// Internal geometry helpers used during baking
// ---------------------------------------------------------------------------

function flatDist(ax: number, az: number, bx: number, bz: number): number {
  return Math.hypot(ax - bx, az - bz);
}

function dist3(ax: number, ay: number, az: number, bx: number, by: number, bz: number): number {
  return Math.hypot(ax - bx, ay - by, az - bz);
}

function groundUnderAt(
  solids: readonly Solid[],
  boxIndex: BoxIndex,
  terrain: TerrainData | undefined,
  x: number,
  y: number,
  z: number,
  stepHeight: number,
): number {
  let best = terrain ? terrainHeight(terrain, x, z) : 0;
  if (best > y + stepHeight) best = -Infinity;

  const count = boxIndex.gather(x, z, 0.2);
  for (let i = 0; i < count; i++) {
    const idx = boxIndex.found[i]!;
    const s = solids[idx]!;
    if (x < s.min[0] || x > s.max[0] || z < s.min[2] || z > s.max[2]) continue;
    const top = s.max[1];
    if (top <= y + stepHeight && top > best) {
      best = top;
    }
  }
  return best === -Infinity ? (terrain ? terrainHeight(terrain, x, z) : 0) : best;
}

function ceilingOverAt(
  solids: readonly Solid[],
  boxIndex: BoxIndex,
  x: number,
  y: number,
  z: number,
  agentHeight: number,
): number {
  let lowest = Infinity;
  const count = boxIndex.gather(x, z, 0.1);
  for (let i = 0; i < count; i++) {
    const idx = boxIndex.found[i]!;
    const s = solids[idx]!;
    if (x < s.min[0] || x > s.max[0] || z < s.min[2] || z > s.max[2]) continue;
    const bot = s.min[1];
    if (bot >= y + agentHeight * 0.5 && bot < lowest) {
      lowest = bot;
    }
  }
  return lowest;
}

function wallClearance(
  solids: readonly Solid[],
  boxIndex: BoxIndex,
  x: number,
  y: number,
  z: number,
  reach: number,
  agentHeight: number,
  stepHeight: number,
  ignoreBreakable = false,
): { dist: number; normalX: number; normalZ: number; boxIdx: number } {
  const yBot = y + stepHeight;
  const yTop = y + agentHeight;
  let minDist = reach;
  let nx = 0;
  let nz = 0;
  let hitBox = -1;

  const count = boxIndex.gather(x, z, reach);
  for (let i = 0; i < count; i++) {
    const idx = boxIndex.found[i]!;
    const s = solids[idx]!;
    if (ignoreBreakable && s.breakable) continue;
    if (s.max[1] <= yBot || s.min[1] >= yTop) continue;

    const cx = Math.max(s.min[0], Math.min(x, s.max[0]));
    const cz = Math.max(s.min[2], Math.min(z, s.max[2]));
    const dx = cx - x;
    const dz = cz - z;
    const d = Math.hypot(dx, dz);
    if (d < minDist) {
      minDist = d;
      hitBox = idx;
      if (d > 1e-6) {
        nx = dx / d;
        nz = dz / d;
      } else {
        nx = 1;
        nz = 0;
      }
    }
  }
  return { dist: minDist, normalX: nx, normalZ: nz, boxIdx: hitBox };
}

function hasSightLine(
  boxIndex: BoxIndex,
  terrain: TerrainData | undefined,
  from: Vec3Tuple,
  to: Vec3Tuple,
): boolean {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const len = Math.hypot(dx, dy, dz);
  if (len < 1e-5) return true;
  const dir: Vec3Tuple = [dx / len, dy / len, dz / len];

  const boxHit = boxIndex.ray(from, dir, true);
  if (boxHit < len - 0.15) return false;

  if (terrain) {
    const tHit = rayTerrain(terrain, from, dir, len - 0.15);
    if (tHit < len - 0.15) return false;
  }
  return true;
}

function floodReachable(nav: BakedNav, seeds: number[]): void {
  const queue = [...seeds];
  let head = 0;
  while (head < queue.length) {
    const node = queue[head++]!;
    const g = nav.grids[nav.nodeGrid[node]!]!;
    const levelNodes = g.nodeAt[nav.nodeLevel[node]!]!;
    const cell = nav.nodeCell[node]!;
    const mask = nav.openMask[node]!;
    const cols = g.cols;
    const col = cell % cols;
    const row = (cell / cols) | 0;

    if ((mask & 1) !== 0 && col + 1 < cols) {
      const next = levelNodes[cell + 1]!;
      if (next >= 0 && (nav.nodeFlags[next]! & NavNodeFlag.Reachable) === 0) {
        nav.nodeFlags[next] = nav.nodeFlags[next]! | NavNodeFlag.Reachable;
        queue.push(next);
      }
    }
    if ((mask & 2) !== 0 && col > 0) {
      const next = levelNodes[cell - 1]!;
      if (next >= 0 && (nav.nodeFlags[next]! & NavNodeFlag.Reachable) === 0) {
        nav.nodeFlags[next] = nav.nodeFlags[next]! | NavNodeFlag.Reachable;
        queue.push(next);
      }
    }
    if ((mask & 4) !== 0 && row + 1 < g.rows) {
      const next = levelNodes[cell + cols]!;
      if (next >= 0 && (nav.nodeFlags[next]! & NavNodeFlag.Reachable) === 0) {
        nav.nodeFlags[next] = nav.nodeFlags[next]! | NavNodeFlag.Reachable;
        queue.push(next);
      }
    }
    if ((mask & 8) !== 0 && row > 0) {
      const next = levelNodes[cell - cols]!;
      if (next >= 0 && (nav.nodeFlags[next]! & NavNodeFlag.Reachable) === 0) {
        nav.nodeFlags[next] = nav.nodeFlags[next]! | NavNodeFlag.Reachable;
        queue.push(next);
      }
    }

    const start = nav.linkStart[node]!;
    const count = nav.linkCount[node]!;
    for (let k = 0; k < count; k++) {
      const link = nav.links[start + k]!;
      if (link.gateBoxIdx >= 0 && !nav.isBoxBroken(link.gateBoxIdx)) continue;
      if ((nav.nodeFlags[link.to]! & NavNodeFlag.Reachable) === 0) {
        nav.nodeFlags[link.to] = nav.nodeFlags[link.to]! | NavNodeFlag.Reachable;
        queue.push(link.to);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// 2D Tilemap Baker
// ---------------------------------------------------------------------------

function bake2DTileNav(level: LevelData): BakedNav {
  const layers = level.tileLayers ?? [];
  const base = layers[0]!;
  const cols = base.width;
  const rows = base.height;
  const cellSize = base.tileSize;
  const x0 = base.originX ?? 0;
  const z0 = base.originY ?? 0;

  // Combine solid cells across all collidable layers
  const blocked = new Uint8Array(cols * rows);
  for (let l = 0; l < layers.length; l++) {
    const layer = layers[l]!;
    if (layer.width !== cols || layer.height !== rows) continue;
    for (let i = 0; i < cols * rows; i++) {
      const flag = layer.flags ? layer.flags[i]! : 0;
      const isSolidFlag = (flag & TileFlag.Solid) !== 0;
      const isSolidTile = layer.collidable === true && (layer.tiles[i] ?? 0) !== 0;
      if (isSolidFlag || isSolidTile) {
        blocked[i] = 1;
      }
    }
  }

  const nodeAt = new Int32Array(cols * rows).fill(-1);
  const xs: number[] = [];
  const ys: number[] = [];
  const zs: number[] = [];
  const cells: number[] = [];
  const flags: number[] = [];

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const cell = r * cols + c;
      if (blocked[cell] !== 0) continue;
      const id = xs.length;
      nodeAt[cell] = id;
      xs.push(x0 + (c + 0.5) * cellSize);
      ys.push(0);
      zs.push(z0 + (r + 0.5) * cellSize);
      cells.push(cell);
      flags.push(0);
    }
  }

  const nodeCount = xs.length;
  const openMask = new Uint8Array(nodeCount);
  const coverSpots: CoverSpot[] = [];

  for (let n = 0; n < nodeCount; n++) {
    const cell = cells[n]!;
    const c = cell % cols;
    const r = (cell / cols) | 0;
    let mask = 0;
    let wallNx = 0;
    let wallNz = 0;
    let nearWall = false;

    if (c + 1 < cols) {
      if (nodeAt[cell + 1]! >= 0) mask |= 1;
      else { nearWall = true; wallNx += 1; }
    }
    if (c > 0) {
      if (nodeAt[cell - 1]! >= 0) mask |= 2;
      else { nearWall = true; wallNx -= 1; }
    }
    if (r + 1 < rows) {
      if (nodeAt[cell + cols]! >= 0) mask |= 4;
      else { nearWall = true; wallNz += 1; }
    }
    if (r > 0) {
      if (nodeAt[cell - cols]! >= 0) mask |= 8;
      else { nearWall = true; wallNz -= 1; }
    }
    openMask[n] = mask;
    if (nearWall) {
      flags[n] = flags[n]! | NavNodeFlag.Cover;
      const len = Math.hypot(wallNx, wallNz) || 1;
      coverSpots.push({
        node: n,
        p: [xs[n]!, 0, zs[n]!],
        wallNormal: [wallNx / len, wallNz / len],
        wallDist: cellSize * 0.5,
      });
    }
  }

  const grid: NavGridDesc = {
    cellSize,
    x0: x0 + cellSize * 0.5,
    z0: z0 + cellSize * 0.5,
    cols,
    rows,
    isTerrain: false,
    isIndoor: false,
    levels: [0],
    nodeAt: [nodeAt],
  };

  const nav = new BakedNav({
    is2D: true,
    grids: [grid],
    nodeCount,
    nodeX: Float32Array.from(xs),
    nodeY: Float32Array.from(ys),
    nodeZ: Float32Array.from(zs),
    nodeGrid: new Uint16Array(nodeCount),
    nodeLevel: new Uint16Array(nodeCount),
    nodeCell: Int32Array.from(cells),
    nodeFlags: Uint8Array.from(flags),
    openMask,
    links: [],
    coverSpots,
    perches: [],
    boxCount: level.solids.length,
  });

  // Mark reachability from spawns (or first walkable node)
  const seeds: number[] = [];
  for (let i = 0; i < level.spawns.length; i++) {
    const n = findNearestNode(nav, level.spawns[i]!, false);
    if (n >= 0) {
      nav.nodeFlags[n] = nav.nodeFlags[n]! | NavNodeFlag.Reachable;
      seeds.push(n);
    }
  }
  if (seeds.length === 0 && nodeCount > 0) {
    nav.nodeFlags[0] = nav.nodeFlags[0]! | NavNodeFlag.Reachable;
    seeds.push(0);
  }
  floodReachable(nav, seeds);
  return nav;
}

// ---------------------------------------------------------------------------
// Main 3D & Hybrid Tactical Nav Baker
// ---------------------------------------------------------------------------

/**
 * Bakes a 2D or 3D `LevelData` into a `BakedNav` containing walkable grids,
 * stairs/ladders/doorways/breakable links, cover spots, and elevated perches.
 */
export function bakeTacticalNav(level: LevelData, options: BakeNavOptions = {}): BakedNav {
  if ((level.tileLayers?.length ?? 0) > 0 && level.solids.length === 0 && !level.terrain) {
    return bake2DTileNav(level);
  }

  const solids = level.solids;
  const boxIndex = level.boxIndex ?? buildLevelBoxIndex(solids);
  const terrain = level.terrain;

  const cellSize = options.cellSize ?? 1.0;
  const terrainCellSize = options.terrainCellSize ?? 2.0;
  const agentRadius = options.agentRadius ?? 0.35;
  const agentHeight = options.agentHeight ?? 1.7;
  const stepHeight = options.stepHeight ?? 0.35;
  const maxTerrainRise = options.maxTerrainRise ?? 1.2;
  const minFloorArea = options.minFloorArea ?? 4.0;
  const perchMinElevation = options.perchMinElevation ?? 2.5;
  const coverWallDist = options.coverWallDist ?? 1.5;

  const width = level.size;
  const depth = level.depth ?? level.size;
  const halfW = width * 0.5;
  const halfD = depth * 0.5;

  const grids: NavGridDesc[] = [];
  const nodeX: number[] = [];
  const nodeY: number[] = [];
  const nodeZ: number[] = [];
  const nodeGrid: number[] = [];
  const nodeLevel: number[] = [];
  const nodeCell: number[] = [];
  const nodeFlags: number[] = [];
  const openMaskArr: number[] = [];

  const addNode = (
    gIdx: number,
    lvlIdx: number,
    cell: number,
    x: number,
    y: number,
    z: number,
    isIndoor: boolean,
    nodeAtLevel: Int32Array,
  ): number => {
    const id = nodeX.length;
    nodeAtLevel[cell] = id;
    nodeX.push(x);
    nodeY.push(y);
    nodeZ.push(z);
    nodeGrid.push(gIdx);
    nodeLevel.push(lvlIdx);
    nodeCell.push(cell);
    nodeFlags.push(isIndoor ? NavNodeFlag.Indoor : 0);
    openMaskArr.push(0);
    return id;
  };

  // Discover distinct horizontal floor elevations from solids (excluding stair flights)
  const discoverFloorLevels = (
    minX: number,
    maxX: number,
    minZ: number,
    maxZ: number,
    includeZeroGround: boolean,
  ): number[] => {
    const levelSet = new Set<number>();
    if (includeZeroGround) levelSet.add(0);
    for (let i = 0; i < solids.length; i++) {
      const s = solids[i]!;
      if (s.map?.kind === 'flight' || s.breakable || s.finish === 'glass') continue;
      if (s.max[0] < minX || s.min[0] > maxX || s.max[2] < minZ || s.min[2] > maxZ) continue;
      const area = (s.max[0] - s.min[0]) * (s.max[2] - s.min[2]);
      if (area < minFloorArea) continue;
      const top = Math.round(s.max[1] * 100) / 100;
      if (top >= -100 && top <= 500) {
        levelSet.add(top);
      }
    }
    return Array.from(levelSet).sort((a, b) => a - b);
  };

  // -------------------------------------------------------------------------
  // Grid 0: Primary ground / terrain (or multi-floor flat level)
  // -------------------------------------------------------------------------
  const hasTerrain = terrain !== undefined;
  const g0Cell = hasTerrain ? terrainCellSize : cellSize;
  const g0Cols = Math.max(2, Math.round(width / g0Cell) + 1);
  const g0Rows = Math.max(2, Math.round(depth / g0Cell) + 1);
  const g0Levels = hasTerrain ? [0] : discoverFloorLevels(-halfW, halfW, -halfD, halfD, true);
  const g0NodeAt = g0Levels.map(() => new Int32Array(g0Cols * g0Rows).fill(-1));

  for (let lvl = 0; lvl < g0Levels.length; lvl++) {
    const levelY = g0Levels[lvl]!;
    const table = g0NodeAt[lvl]!;
    for (let r = 0; r < g0Rows; r++) {
      const z = -halfD + r * g0Cell;
      for (let c = 0; c < g0Cols; c++) {
        const x = -halfW + c * g0Cell;
        const cell = r * g0Cols + c;

        if (hasTerrain) {
          const y = terrainHeight(terrain, x, z);
          // Skip cells inside solid structures / walls
          const clear = wallClearance(solids, boxIndex, x, y, z, agentRadius + 0.08, agentHeight, stepHeight);
          if (clear.dist < agentRadius) continue;
          // Skip cells directly underneath an indoor roof/building slab (those belong to indoor grid)
          const ceil = ceilingOverAt(solids, boxIndex, x, y, z, agentHeight);
          if (ceil - y < 12) continue;
          addNode(0, 0, cell, x, y, z, false, table);
        } else {
          const ground = groundUnderAt(solids, boxIndex, undefined, x, levelY, z, 0.05);
          if (Math.abs(ground - levelY) > 0.08) continue;
          const clear = wallClearance(solids, boxIndex, x, levelY, z, agentRadius + 0.08, agentHeight, stepHeight);
          if (clear.dist < agentRadius) continue;
          const ceil = ceilingOverAt(solids, boxIndex, x, levelY, z, agentHeight);
          addNode(0, lvl, cell, x, levelY, z, ceil - levelY < 12, table);
        }
      }
    }
  }

  const grid0: NavGridDesc = {
    cellSize: g0Cell,
    x0: -halfW,
    z0: -halfD,
    cols: g0Cols,
    rows: g0Rows,
    isTerrain: hasTerrain,
    isIndoor: false,
    levels: g0Levels,
    nodeAt: g0NodeAt,
  };
  grids.push(grid0);

  // -------------------------------------------------------------------------
  // Indoor Multi-Floor Grids (for terrain levels with buildings / places)
  // -------------------------------------------------------------------------
  if (hasTerrain) {
    // Collect indoor areas from `level.places` or from elevated slab clusters
    const indoorAreas: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }> = [];
    if (level.places && level.places.length > 0) {
      for (let i = 0; i < level.places.length; i++) {
        const pl = level.places[i]!;
        indoorAreas.push({
          minX: pl.x[0] - 1,
          maxX: pl.x[1] + 1,
          minZ: pl.z[0] - 1,
          maxZ: pl.z[1] + 1,
        });
      }
    } else if (solids.length > 0) {
      // Fallback: bounding box of all non-terrain solids if any have ceilings/floors
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      let foundSlab = false;
      for (let i = 0; i < solids.length; i++) {
        const s = solids[i]!;
        if (s.terrain) continue;
        const area = (s.max[0] - s.min[0]) * (s.max[2] - s.min[2]);
        if (area >= minFloorArea) {
          foundSlab = true;
          if (s.min[0] < minX) minX = s.min[0];
          if (s.max[0] > maxX) maxX = s.max[0];
          if (s.min[2] < minZ) minZ = s.min[2];
          if (s.max[2] > maxZ) maxZ = s.max[2];
        }
      }
      if (foundSlab) {
        indoorAreas.push({ minX: minX - 1, maxX: maxX + 1, minZ: minZ - 1, maxZ: maxZ + 1 });
      }
    }

    for (let a = 0; a < indoorAreas.length; a++) {
      const area = indoorAreas[a]!;
      const inLevels = discoverFloorLevels(area.minX, area.maxX, area.minZ, area.maxZ, false);
      // Also capture narrower elevated walkways (e.g. skybridge decks) inside this place area
      const areaLevelSet = new Set<number>(inLevels);
      for (let i = 0; i < solids.length; i++) {
        const s = solids[i]!;
        if (s.map?.kind === 'flight' || s.breakable || s.finish === 'glass') continue;
        if (s.max[0] < area.minX || s.min[0] > area.maxX || s.max[2] < area.minZ || s.min[2] > area.maxZ) continue;
        const sArea = (s.max[0] - s.min[0]) * (s.max[2] - s.min[2]);
        const sThick = s.max[1] - s.min[1];
        if (sArea >= 2.0 && sThick <= 0.6) {
          const top = Math.round(s.max[1] * 100) / 100;
          if (top >= -100 && top <= 500) areaLevelSet.add(top);
        }
      }
      const resolvedInLevels = Array.from(areaLevelSet).sort((x, y) => x - y);
      if (resolvedInLevels.length === 0) continue;

      const gIdx = grids.length;
      const iCols = Math.max(2, Math.ceil((area.maxX - area.minX) / cellSize) + 1);
      const iRows = Math.max(2, Math.ceil((area.maxZ - area.minZ) / cellSize) + 1);
      const iNodeAt = resolvedInLevels.map(() => new Int32Array(iCols * iRows).fill(-1));
      let addedAny = false;

      for (let lvl = 0; lvl < resolvedInLevels.length; lvl++) {
        const levelY = resolvedInLevels[lvl]!;
        const table = iNodeAt[lvl]!;
        for (let r = 0; r < iRows; r++) {
          const z = area.minZ + r * cellSize;
          for (let c = 0; c < iCols; c++) {
            const x = area.minX + c * cellSize;
            const ground = groundUnderAt(solids, boxIndex, undefined, x, levelY, z, 0.08);
            if (Math.abs(ground - levelY) > 0.08) continue;
            const clear = wallClearance(solids, boxIndex, x, levelY, z, agentRadius + 0.06, agentHeight, stepHeight);
            if (clear.dist < agentRadius) continue;
            const ceil = ceilingOverAt(solids, boxIndex, x, levelY, z, agentHeight);
            addNode(gIdx, lvl, r * iCols + c, x, levelY, z, ceil - levelY < 12, table);
            addedAny = true;
          }
        }
      }

      if (addedAny) {
        grids.push({
          cellSize,
          x0: area.minX,
          z0: area.minZ,
          cols: iCols,
          rows: iRows,
          isTerrain: false,
          isIndoor: true,
          levels: resolvedInLevels,
          nodeAt: iNodeAt,
        });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Compute 4-way cardinal walkability masks within each grid & floor
  // -------------------------------------------------------------------------
  const breakableLinks: NavLink[] = [];
  const seenBreakablePairs = new Set<string>();

  for (let n = 0; n < nodeX.length; n++) {
    const gIdx = nodeGrid[n]!;
    const g = grids[gIdx]!;
    const lvl = nodeLevel[n]!;
    const table = g.nodeAt[lvl]!;
    const cell = nodeCell[n]!;
    const col = cell % g.cols;
    const row = (cell / g.cols) | 0;
    const x = nodeX[n]!;
    const y = nodeY[n]!;
    const z = nodeZ[n]!;

    const dirs: readonly [number, number, number][] = [
      [1, 0, 1],
      [-1, 0, 2],
      [0, 1, 4],
      [0, -1, 8],
    ];

    let mask = 0;
    for (let d = 0; d < dirs.length; d++) {
      const [dc, dr, bit] = dirs[d]!;
      const nc = col + dc;
      const nr = row + dr;
      if (nc < 0 || nc >= g.cols || nr < 0 || nr >= g.rows) continue;
      const next = table[nr * g.cols + nc]!;
      if (next < 0) continue;

      const ny = nodeY[next]!;
      if (g.isTerrain && Math.abs(ny - y) > maxTerrainRise) continue;

      const mx = (x + nodeX[next]!) * 0.5;
      const mz = (z + nodeZ[next]!) * 0.5;
      const my = (y + ny) * 0.5;
      const midClear = wallClearance(solids, boxIndex, mx, my, mz, agentRadius + 0.05, agentHeight, stepHeight);
      if (midClear.dist >= agentRadius) {
        mask |= bit;
      } else if (midClear.boxIdx >= 0 && solids[midClear.boxIdx]!.breakable) {
        // Check if passage opens once this breakable box shatters!
        const withoutBreak = wallClearance(
          solids,
          boxIndex,
          mx,
          my,
          mz,
          agentRadius + 0.05,
          agentHeight,
          stepHeight,
          true,
        );
        if (withoutBreak.dist >= agentRadius) {
          const pairKey = `${n}:${next}:${midClear.boxIdx}`;
          if (!seenBreakablePairs.has(pairKey)) {
            seenBreakablePairs.add(pairKey);
            breakableLinks.push({
              from: n,
              to: next,
              cost: g.cellSize,
              kind: 'breakable',
              via: [],
              gateBoxIdx: midClear.boxIdx,
            });
          }
        }
      }
    }
    openMaskArr[n] = mask;
  }

  // Also check breakable boxes spanning across 2 cells (e.g. a wall occupying a cell center)
  for (let b = 0; b < solids.length; b++) {
    const s = solids[b]!;
    if (!s.breakable) continue;
    const cx = (s.min[0] + s.max[0]) * 0.5;
    const cz = (s.min[2] + s.max[2]) * 0.5;
    const sy = s.min[1];
    const spanX = s.max[0] - s.min[0];
    const spanZ = s.max[2] - s.min[2];
    const alongX = spanX >= spanZ;
    const offset = (alongX ? spanZ * 0.5 : spanX * 0.5) + cellSize;

    const sideA: Vec3Tuple = alongX ? [cx, sy, cz - offset] : [cx - offset, sy, cz];
    const sideB: Vec3Tuple = alongX ? [cx, sy, cz + offset] : [cx + offset, sy, cz];

    const nA = findNearestNodeInArrays(grids, nodeX, nodeY, nodeZ, sideA, 2.5);
    const nB = findNearestNodeInArrays(grids, nodeX, nodeY, nodeZ, sideB, 2.5);
    if (nA >= 0 && nB >= 0 && nA !== nB) {
      const k1 = `${nA}:${nB}:${b}`;
      const k2 = `${nB}:${nA}:${b}`;
      const cost = dist3(nodeX[nA]!, nodeY[nA]!, nodeZ[nA]!, nodeX[nB]!, nodeY[nB]!, nodeZ[nB]!);
      if (!seenBreakablePairs.has(k1)) {
        seenBreakablePairs.add(k1);
        breakableLinks.push({ from: nA, to: nB, cost, kind: 'breakable', via: [[cx, nodeY[nA]!, cz]], gateBoxIdx: b });
      }
      if (!seenBreakablePairs.has(k2)) {
        seenBreakablePairs.add(k2);
        breakableLinks.push({ from: nB, to: nA, cost, kind: 'breakable', via: [[cx, nodeY[nB]!, cz]], gateBoxIdx: b });
      }
    }
  }

  // -------------------------------------------------------------------------
  // Off-mesh Links: Stairs, Ladders, Doorways
  // -------------------------------------------------------------------------
  const links: NavLink[] = [...breakableLinks];

  // 1. Stairs: cluster `map.kind === 'flight'` solids into connected flights
  const flightSolids = solids.filter((s) => s.map?.kind === 'flight');
  if (flightSolids.length > 0) {
    const visitedFlight = new Uint8Array(flightSolids.length);
    for (let i = 0; i < flightSolids.length; i++) {
      if (visitedFlight[i] !== 0) continue;
      // BFS cluster touching stair treads
      const cluster: Solid[] = [flightSolids[i]!];
      visitedFlight[i] = 1;
      for (let q = 0; q < cluster.length; q++) {
        const cur = cluster[q]!;
        const curCx = (cur.min[0] + cur.max[0]) * 0.5;
        const curCz = (cur.min[2] + cur.max[2]) * 0.5;
        for (let j = 0; j < flightSolids.length; j++) {
          if (visitedFlight[j] !== 0) continue;
          const oth = flightSolids[j]!;
          const othCx = (oth.min[0] + oth.max[0]) * 0.5;
          const othCz = (oth.min[2] + oth.max[2]) * 0.5;
          const sameLine = Math.abs(curCx - othCx) <= 0.15 || Math.abs(curCz - othCz) <= 0.15;
          const gapX = Math.max(0, Math.max(cur.min[0] - oth.max[0], oth.min[0] - cur.max[0]));
          const gapY = Math.max(0, Math.max(cur.min[1] - oth.max[1], oth.min[1] - cur.max[1]));
          const gapZ = Math.max(0, Math.max(cur.min[2] - oth.max[2], oth.min[2] - cur.max[2]));
          if (sameLine && gapX <= 0.5 && gapY <= 0.4 && gapZ <= 0.5 && Math.abs(cur.max[1] - oth.max[1]) <= 0.45) {
            visitedFlight[j] = 1;
            cluster.push(oth);
          }
        }
      }

      cluster.sort((a, b) => a.max[1] - b.max[1]);
      const lowStep = cluster[0]!;
      const highStep = cluster[cluster.length - 1]!;
      const lowY = lowStep.min[1];
      const highY = highStep.max[1];
      if (highY - lowY < 0.5) continue;

      const lowCx = (lowStep.min[0] + lowStep.max[0]) * 0.5;
      const lowCz = (lowStep.min[2] + lowStep.max[2]) * 0.5;
      const highCx = (highStep.min[0] + highStep.max[0]) * 0.5;
      const highCz = (highStep.min[2] + highStep.max[2]) * 0.5;

      const dirX = highCx - lowCx;
      const dirZ = highCz - lowCz;
      const dLen = Math.hypot(dirX, dirZ) || 1;
      const ux = dirX / dLen;
      const uz = dirZ / dLen;

      // Probe just off the bottom and top of the flight
      const footProbe: Vec3Tuple = [lowCx - ux * 1.0, lowY, lowCz - uz * 1.0];
      const topProbe: Vec3Tuple = [highCx + ux * 1.0, highY, highCz + uz * 1.0];

      const footNode = findNearestNodeInArrays(grids, nodeX, nodeY, nodeZ, footProbe, 3.0, 0.8);
      const topNode = findNearestNodeInArrays(grids, nodeX, nodeY, nodeZ, topProbe, 3.0, 0.8);

      if (footNode >= 0 && topNode >= 0 && footNode !== topNode) {
        const via: Vec3Tuple[] = [];
        const stepSample = Math.max(1, Math.floor(cluster.length / 4));
        for (let k = 0; k < cluster.length; k += stepSample) {
          const st = cluster[k]!;
          via.push([(st.min[0] + st.max[0]) * 0.5, st.max[1], (st.min[2] + st.max[2]) * 0.5]);
        }
        const cost = dist3(
          nodeX[footNode]!,
          nodeY[footNode]!,
          nodeZ[footNode]!,
          nodeX[topNode]!,
          nodeY[topNode]!,
          nodeZ[topNode]!,
        );
        links.push({ from: footNode, to: topNode, cost, kind: 'stairs', via, gateBoxIdx: -1 });
        links.push({
          from: topNode,
          to: footNode,
          cost,
          kind: 'stairs',
          via: [...via].reverse(),
          gateBoxIdx: -1,
        });
      }
    }
  }

  // 2. Ladders
  const ladders = level.ladders ?? [];
  for (let i = 0; i < ladders.length; i++) {
    const lad = ladders[i]!;
    const outX = Math.sin(lad.yaw);
    const outZ = Math.cos(lad.yaw);
    const footPt: Vec3Tuple = [lad.p[0] + outX * 0.5, lad.p[1], lad.p[2] + outZ * 0.5];
    const topY = lad.p[1] + lad.height;
    const topPt: Vec3Tuple = [lad.p[0] - outX * 0.8, topY, lad.p[2] - outZ * 0.8];

    const footNode = findNearestNodeInArrays(grids, nodeX, nodeY, nodeZ, footPt, 2.5, 0.9);
    const topNode = findNearestNodeInArrays(grids, nodeX, nodeY, nodeZ, topPt, 2.5, 0.9);

    if (footNode >= 0 && topNode >= 0 && footNode !== topNode) {
      const via: Vec3Tuple[] = [
        [lad.p[0] + outX * 0.4, lad.p[1], lad.p[2] + outZ * 0.4],
        [lad.p[0] + outX * 0.4, topY, lad.p[2] + outZ * 0.4],
        [lad.p[0] - outX * 0.6, topY, lad.p[2] - outZ * 0.6],
      ];
      const cost = lad.height * 1.5;
      links.push({ from: footNode, to: topNode, cost, kind: 'ladder', via, gateBoxIdx: -1 });
      links.push({
        from: topNode,
        to: footNode,
        cost,
        kind: 'ladder',
        via: [...via].reverse(),
        gateBoxIdx: -1,
      });
    }
  }

  // 3. Doorways (connecting outdoor terrain grid <-> indoor grids or rooms across doors)
  const mechanisms = level.mechanisms ?? [];
  for (let i = 0; i < mechanisms.length; i++) {
    const m = mechanisms[i]!;
    if (m.kind !== 'slidingDoor' && m.kind !== 'hingeDoor') continue;

    let mid: Vec3Tuple;
    let nx: number;
    let nz: number;
    if (m.kind === 'slidingDoor') {
      const along = (m.span[0] + m.span[1]) * 0.5;
      const across = (m.across[0] + m.across[1]) * 0.5;
      mid = m.axis === 'x' ? [along, m.y[0], across] : [across, m.y[0], along];
      nx = m.axis === 'x' ? 0 : 1;
      nz = m.axis === 'x' ? 1 : 0;
    } else {
      const cx = m.hinge[0] + Math.cos(m.closedYaw) * m.width * 0.5;
      const cz = m.hinge[2] + Math.sin(m.closedYaw) * m.width * 0.5;
      mid = [cx, m.hinge[1], cz];
      nx = -Math.sin(m.closedYaw);
      nz = Math.cos(m.closedYaw);
    }

    const side1: Vec3Tuple = [mid[0] + nx * 1.2, mid[1], mid[2] + nz * 1.2];
    const side2: Vec3Tuple = [mid[0] - nx * 1.2, mid[1], mid[2] - nz * 1.2];

    const n1 = findNearestNodeInArrays(grids, nodeX, nodeY, nodeZ, side1, 3.5, 1.5);
    const n2 = findNearestNodeInArrays(grids, nodeX, nodeY, nodeZ, side2, 3.5, 1.5);

    if (n1 >= 0 && n2 >= 0 && n1 !== n2) {
      const cost = dist3(nodeX[n1]!, nodeY[n1]!, nodeZ[n1]!, nodeX[n2]!, nodeY[n2]!, nodeZ[n2]!);
      links.push({ from: n1, to: n2, cost, kind: 'doorway', via: [mid], gateBoxIdx: -1 });
      links.push({ from: n2, to: n1, cost, kind: 'doorway', via: [mid], gateBoxIdx: -1 });
    }
  }

  // 4. Cross-grid portal stitching (links open doorways `mechanism: false`, skybridges, and
  //    overlapping indoor/outdoor grids on multi-grid & terrain levels without crossing walls)
  if (grids.length > 1) {
    const linkedPairs = new Set<string>();
    for (let i = 0; i < links.length; i++) {
      const l = links[i]!;
      const lo = l.from < l.to ? l.from : l.to;
      const hi = l.from < l.to ? l.to : l.from;
      linkedPairs.add(`${lo}:${hi}`);
    }

    for (let n = 0; n < nodeX.length; n++) {
      const gAIdx = nodeGrid[n]!;
      if (gAIdx === 0) continue;
      const gA = grids[gAIdx]!;
      const xA = nodeX[n]!;
      const yA = nodeY[n]!;
      const zA = nodeZ[n]!;

      for (let gBIdx = 0; gBIdx < gAIdx; gBIdx++) {
        const gB = grids[gBIdx]!;
        const maxFlat = Math.max(gA.cellSize, gB.cellSize) * 1.45;
        const maxY = gB.isTerrain ? maxTerrainRise : 0.65;
        const reach = Math.max(1, Math.ceil(maxFlat / gB.cellSize));
        const cx = Math.round((xA - gB.x0) / gB.cellSize);
        const cz = Math.round((zA - gB.z0) / gB.cellSize);
        const rMin = Math.max(0, cz - reach);
        const rMax = Math.min(gB.rows - 1, cz + reach);
        const cMin = Math.max(0, cx - reach);
        const cMax = Math.min(gB.cols - 1, cx + reach);
        if (rMin > rMax || cMin > cMax) continue;

        let bestM = -1;
        let bestDist = Infinity;

        for (let lvl = 0; lvl < gB.nodeAt.length; lvl++) {
          const table = gB.nodeAt[lvl]!;
          for (let r = rMin; r <= rMax; r++) {
            const rowOff = r * gB.cols;
            for (let c = cMin; c <= cMax; c++) {
              const m = table[rowOff + c]!;
              if (m < 0) continue;
              const yB = nodeY[m]!;
              if (Math.abs(yB - yA) > maxY) continue;
              const xB = nodeX[m]!;
              const zB = nodeZ[m]!;
              const fd = flatDist(xA, zA, xB, zB);
              if (fd > maxFlat) continue;
              const d = dist3(xA, yA, zA, xB, yB, zB);
              if (d >= bestDist) continue;

              const mx = (xA + xB) * 0.5;
              const my = (yA + yB) * 0.5;
              const mz = (zA + zB) * 0.5;
              const midClear = wallClearance(
                solids,
                boxIndex,
                mx,
                my,
                mz,
                agentRadius + 0.04,
                agentHeight,
                stepHeight,
              );
              if (midClear.dist < agentRadius * 0.85) continue;

              // Confirm unobstructed horizontal passage at hip and chest height (blocks walls & intact glass)
              if (d > 0.12) {
                const ux = (xB - xA) / d;
                const uy = (yB - yA) / d;
                const uz = (zB - zA) / d;
                const hitLow = boxIndex.ray([xA, yA + 0.65, zA], [ux, uy, uz], false);
                if (hitLow < d - 0.05) continue;
                const hitHigh = boxIndex.ray([xA, yA + 1.35, zA], [ux, uy, uz], false);
                if (hitHigh < d - 0.05) continue;
              }

              bestDist = d;
              bestM = m;
            }
          }
        }

        if (bestM >= 0) {
          const lo = n < bestM ? n : bestM;
          const hi = n < bestM ? bestM : n;
          const key = `${lo}:${hi}`;
          if (!linkedPairs.has(key)) {
            linkedPairs.add(key);
            const cost = Math.max(0.25, bestDist);
            const via: Vec3Tuple[] =
              bestDist > 1.2
                ? [[(xA + nodeX[bestM]!) * 0.5, (yA + nodeY[bestM]!) * 0.5, (zA + nodeZ[bestM]!) * 0.5]]
                : [];
            links.push({ from: n, to: bestM, cost, kind: 'doorway', via, gateBoxIdx: -1 });
            links.push({ from: bestM, to: n, cost, kind: 'doorway', via, gateBoxIdx: -1 });
          }
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Extract Cover Spots & Elevated Sniper/Overwatch Perches
  // -------------------------------------------------------------------------
  const coverSpots: CoverSpot[] = [];
  const perches: PerchSpot[] = [];
  const perchBuckets = new Set<string>();
  const glassPanes = solids.filter((s) => s.finish === 'glass' && s.max[1] - s.min[1] >= 1.0);
  const watchTargets: Vec3Tuple[] = [
    ...level.spawns,
    ...(level.pickups ?? []),
    [0, terrain ? terrainHeight(terrain, 0, 0) : 0, 0],
  ];

  for (let n = 0; n < nodeX.length; n++) {
    const x = nodeX[n]!;
    const y = nodeY[n]!;
    const z = nodeZ[n]!;

    // Cover spot: wall-backed walkable cell with cover >= chest height
    const wall = wallClearance(solids, boxIndex, x, y, z, coverWallDist, 1.4, 0.5);
    if (wall.boxIdx >= 0 && wall.dist < coverWallDist) {
      const wallSolid = solids[wall.boxIdx]!;
      if (wallSolid.finish !== 'glass' && wallSolid.max[1] >= y + 1.1) {
        nodeFlags[n] = nodeFlags[n]! | NavNodeFlag.Cover;
        coverSpots.push({
          node: n,
          p: [x, y, z],
          wallNormal: [wall.normalX, wall.normalZ],
          wallDist: wall.dist,
        });
      }
    }

    // Perch spot: elevated roof/ledge edge or elevated indoor window cell
    const localGround = terrain ? terrainHeight(terrain, x, z) : 0;
    const elevation = y - localGround;
    if (elevation >= perchMinElevation) {
      const mask = openMaskArr[n]!;
      const isEdgeCell = mask !== 15;
      const isIndoor = (nodeFlags[n]! & NavNodeFlag.Indoor) !== 0;

      // Check proximity to a glass window pane
      let nearWindow = false;
      for (let p = 0; p < glassPanes.length; p++) {
        const pane = glassPanes[p]!;
        if (pane.max[1] < y + 1.2 || pane.min[1] > y + agentHeight) continue;
        const dx = x - Math.max(pane.min[0], Math.min(x, pane.max[0]));
        const dz = z - Math.max(pane.min[2], Math.min(z, pane.max[2]));
        if (Math.hypot(dx, dz) <= 3.0) {
          nearWindow = true;
          break;
        }
      }

      if (isEdgeCell || nearWindow) {
        const bucket = `${Math.floor(x / 3)},${Math.floor(z / 3)},${Math.round(y)}`;
        if (!perchBuckets.has(bucket)) {
          const eye: Vec3Tuple = [x, y + 1.5, z];
          let viewTarget: Vec3Tuple | undefined;
          for (let t = 0; t < watchTargets.length; t++) {
            const wt = watchTargets[t]!;
            const d = flatDist(x, z, wt[0], wt[2]);
            if (d < 3 || d > 80) continue;
            if (hasSightLine(boxIndex, terrain, eye, [wt[0], wt[1] + 1.2, wt[2]])) {
              viewTarget = wt;
              break;
            }
          }
          if (viewTarget || isEdgeCell) {
            perchBuckets.add(bucket);
            nodeFlags[n] = nodeFlags[n]! | NavNodeFlag.Perch;
            perches.push({
              node: n,
              p: [x, y, z],
              view: viewTarget ?? [0, localGround, 0],
              elevation,
              kind: nearWindow ? 'window' : isIndoor ? 'ledge' : 'roof',
            });
          }
        }
      }
    }
  }

  const nav = new BakedNav({
    is2D: false,
    grids,
    nodeCount: nodeX.length,
    nodeX: Float32Array.from(nodeX),
    nodeY: Float32Array.from(nodeY),
    nodeZ: Float32Array.from(nodeZ),
    nodeGrid: Uint16Array.from(nodeGrid),
    nodeLevel: Uint16Array.from(nodeLevel),
    nodeCell: Int32Array.from(nodeCell),
    nodeFlags: Uint8Array.from(nodeFlags),
    openMask: Uint8Array.from(openMaskArr),
    links,
    coverSpots,
    perches,
    boxCount: solids.length,
    terrain,
    boundBoxIndex: boxIndex,
  });

  // Flood reachability from spawns (fallback to first walkable node if spawns outside grid)
  const seeds: number[] = [];
  for (let i = 0; i < level.spawns.length; i++) {
    const n = findNearestNode(nav, level.spawns[i]!, false);
    if (n >= 0) {
      nav.nodeFlags[n] = nav.nodeFlags[n]! | NavNodeFlag.Reachable;
      seeds.push(n);
    }
  }
  if (seeds.length === 0 && nav.nodeCount > 0) {
    nav.nodeFlags[0] = nav.nodeFlags[0]! | NavNodeFlag.Reachable;
    seeds.push(0);
  }
  floodReachable(nav, seeds);

  return nav;
}

// ---------------------------------------------------------------------------
// Nearest-Node Lookup
// ---------------------------------------------------------------------------

function findNearestNodeInArrays(
  grids: readonly NavGridDesc[],
  nodeX: readonly number[],
  nodeY: readonly number[],
  nodeZ: readonly number[],
  p: Vec3Tuple,
  maxFlatDist = 4.0,
  maxYDiff = 2.5,
): number {
  let best = -1;
  let bestScore = Infinity;

  for (let gIdx = 0; gIdx < grids.length; gIdx++) {
    const g = grids[gIdx]!;
    const cx = Math.round((p[0] - g.x0) / g.cellSize);
    const cz = Math.round((p[2] - g.z0) / g.cellSize);
    const reach = Math.max(1, Math.ceil(maxFlatDist / g.cellSize));

    const rMin = Math.max(0, cz - reach);
    const rMax = Math.min(g.rows - 1, cz + reach);
    const cMin = Math.max(0, cx - reach);
    const cMax = Math.min(g.cols - 1, cx + reach);

    for (let lvl = 0; lvl < g.nodeAt.length; lvl++) {
      const table = g.nodeAt[lvl]!;
      for (let r = rMin; r <= rMax; r++) {
        const rowOff = r * g.cols;
        for (let c = cMin; c <= cMax; c++) {
          const id = table[rowOff + c]!;
          if (id < 0) continue;
          const dy = Math.abs(nodeY[id]! - p[1]);
          if (dy > maxYDiff) continue;
          const d = flatDist(nodeX[id]!, nodeZ[id]!, p[0], p[2]);
          if (d > maxFlatDist) continue;
          const score = d + dy * 2;
          if (score < bestScore) {
            bestScore = score;
            best = id;
          }
        }
      }
    }
  }
  return best;
}

/**
 * Finds the nearest walkable navigation node to `p`, or `-1` if none exists within search radius.
 */
export function findNearestNode(
  nav: BakedNav,
  p: Vec3Tuple,
  requireReachable = true,
  maxFlatDist = 6.0,
  maxYDiff = 2.5,
): number {
  let best = -1;
  let bestScore = Infinity;

  for (let gIdx = 0; gIdx < nav.grids.length; gIdx++) {
    const g = nav.grids[gIdx]!;
    const cx = Math.round((p[0] - g.x0) / g.cellSize);
    const cz = Math.round((p[2] - g.z0) / g.cellSize);
    const reach = Math.max(1, Math.ceil(maxFlatDist / g.cellSize));

    const rMin = Math.max(0, cz - reach);
    const rMax = Math.min(g.rows - 1, cz + reach);
    const cMin = Math.max(0, cx - reach);
    const cMax = Math.min(g.cols - 1, cx + reach);

    for (let lvl = 0; lvl < g.nodeAt.length; lvl++) {
      const table = g.nodeAt[lvl]!;
      for (let r = rMin; r <= rMax; r++) {
        const rowOff = r * g.cols;
        for (let c = cMin; c <= cMax; c++) {
          const id = table[rowOff + c]!;
          if (id < 0) continue;
          if (requireReachable && (nav.nodeFlags[id]! & NavNodeFlag.Reachable) === 0) continue;
          const dy = Math.abs(nav.nodeY[id]! - p[1]);
          if (dy > maxYDiff) continue;
          const d = flatDist(nav.nodeX[id]!, nav.nodeZ[id]!, p[0], p[2]);
          if (d > maxFlatDist) continue;
          const score = d + dy * 2;
          if (score < bestScore) {
            bestScore = score;
            best = id;
          }
        }
      }
    }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Pooled Zero-Alloc A* Pathfinding
// ---------------------------------------------------------------------------

function getWorkspace(nav: BakedNav): AStarWorkspace {
  if (!nav._search) {
    const n = Math.max(1, nav.nodeCount);
    const heapCap = Math.max(64, n * 4);
    nav._search = {
      reached: new Uint32Array(n),
      settled: new Uint32Array(n),
      stamp: 0,
      gCost: new Float64Array(n),
      towardsGoal: new Int32Array(n),
      towardsLink: new Int32Array(n),
      heap: new Int32Array(heapCap),
      priority: new Float64Array(heapCap),
      size: 0,
    };
  }
  return nav._search;
}

function heapPush(ws: AStarWorkspace, node: number, prio: number): void {
  if (ws.size >= ws.heap.length) {
    const nextCap = ws.heap.length * 2;
    const h = new Int32Array(nextCap);
    h.set(ws.heap);
    ws.heap = h;
    const p = new Float64Array(nextCap);
    p.set(ws.priority);
    ws.priority = p;
  }
  let i = ws.size++;
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (ws.priority[parent]! <= prio) break;
    ws.heap[i] = ws.heap[parent]!;
    ws.priority[i] = ws.priority[parent]!;
    i = parent;
  }
  ws.heap[i] = node;
  ws.priority[i] = prio;
}

function heapPop(ws: AStarWorkspace): number {
  const top = ws.heap[0]!;
  const size = --ws.size;
  if (size > 0) {
    const node = ws.heap[size]!;
    const prio = ws.priority[size]!;
    let i = 0;
    for (;;) {
      let child = (i << 1) + 1;
      if (child >= size) break;
      if (child + 1 < size && ws.priority[child + 1]! < ws.priority[child]!) child++;
      if (ws.priority[child]! >= prio) break;
      ws.heap[i] = ws.heap[child]!;
      ws.priority[i] = ws.priority[child]!;
      i = child;
    }
    ws.heap[i] = node;
    ws.priority[i] = prio;
  }
  return top;
}

/**
 * Pooled A* pathfinder over `BakedNav`.
 * Searches across outdoor terrain, indoor floors, stairs, ladders, doorways, and unlocked breakables.
 * Returns world waypoints from `from` to `to` (excluding starting node), or `[]` if already at goal / unreachable.
 */
export function findPath(
  nav: BakedNav,
  from: Vec3Tuple,
  to: Vec3Tuple,
  out?: Vec3Tuple[],
): Vec3Tuple[] {
  const result = out ?? [];
  result.length = 0;
  if (nav.nodeCount === 0) return result;

  const start = findNearestNode(nav, from, false);
  const goal = findNearestNode(nav, to, false);
  if (start < 0 || goal < 0 || start === goal) return result;

  const ws = getWorkspace(nav);
  ws.stamp = (ws.stamp + 1) >>> 0;
  if (ws.stamp === 0) {
    ws.reached.fill(0);
    ws.settled.fill(0);
    ws.stamp = 1;
  }
  const stamp = ws.stamp;
  ws.size = 0;

  const startX = nav.nodeX[start]!;
  const startY = nav.nodeY[start]!;
  const startZ = nav.nodeZ[start]!;

  // Search backward from goal -> start so walking parent pointers produces forward walking order!
  ws.reached[goal] = stamp;
  ws.gCost[goal] = 0;
  ws.towardsGoal[goal] = goal;
  ws.towardsLink[goal] = -1;
  heapPush(ws, goal, dist3(nav.nodeX[goal]!, nav.nodeY[goal]!, nav.nodeZ[goal]!, startX, startY, startZ));

  const relax = (curr: number, next: number, stepCost: number, linkIdx: number): void => {
    if (ws.settled[next] === stamp) return;
    const g = ws.gCost[curr]! + stepCost;
    if (ws.reached[next] === stamp && g >= ws.gCost[next]!) return;
    ws.reached[next] = stamp;
    ws.gCost[next] = g;
    ws.towardsGoal[next] = curr;
    ws.towardsLink[next] = linkIdx;
    const h = dist3(nav.nodeX[next]!, nav.nodeY[next]!, nav.nodeZ[next]!, startX, startY, startZ);
    heapPush(ws, next, g + h);
  };

  while (ws.size > 0) {
    const curr = heapPop(ws);
    if (ws.settled[curr] === stamp) continue;
    ws.settled[curr] = stamp;
    if (curr === start) break;

    const g = nav.grids[nav.nodeGrid[curr]!]!;
    const table = g.nodeAt[nav.nodeLevel[curr]!]!;
    const cell = nav.nodeCell[curr]!;
    const cols = g.cols;
    const col = cell % cols;
    const row = (cell / cols) | 0;
    const mask = nav.openMask[curr]!;
    const stepCost = g.cellSize;

    // 4-way cardinal neighbors
    if ((mask & 1) !== 0 && col + 1 < cols) {
      const next = table[cell + 1]!;
      if (next >= 0) relax(curr, next, stepCost, -1);
    }
    if ((mask & 2) !== 0 && col > 0) {
      const next = table[cell - 1]!;
      if (next >= 0) relax(curr, next, stepCost, -1);
    }
    if ((mask & 4) !== 0 && row + 1 < g.rows) {
      const next = table[cell + cols]!;
      if (next >= 0) relax(curr, next, stepCost, -1);
    }
    if ((mask & 8) !== 0 && row > 0) {
      const next = table[cell - cols]!;
      if (next >= 0) relax(curr, next, stepCost, -1);
    }

    // Off-mesh links (stairs, ladders, doorways, broken gates)
    // Note: since links are bidirectional, traversing from `curr` to `link.to` corresponds to
    // walking from `next` -> `curr` in forward order.
    const lStart = nav.linkStart[curr]!;
    const lCount = nav.linkCount[curr]!;
    for (let k = 0; k < lCount; k++) {
      const linkIdx = lStart + k;
      const link = nav.links[linkIdx]!;
      if (link.gateBoxIdx >= 0 && !nav.isBoxBroken(link.gateBoxIdx)) continue;
      relax(curr, link.to, link.cost, linkIdx);
    }
  }

  if (ws.settled[start] !== stamp) return result;

  let cur = start;
  let guard = 0;
  while (cur !== goal && guard++ < nav.nodeCount) {
    const next = ws.towardsGoal[cur]!;
    const reverseLinkIdx = ws.towardsLink[cur]!;
    if (reverseLinkIdx >= 0) {
      // Find forward link `cur -> next` for its exact `via` waypoints
      const fStart = nav.linkStart[cur]!;
      const fCount = nav.linkCount[cur]!;
      for (let k = 0; k < fCount; k++) {
        const fl = nav.links[fStart + k]!;
        if (fl.to === next) {
          for (let v = 0; v < fl.via.length; v++) {
            const vp = fl.via[v]!;
            result.push([vp[0], vp[1], vp[2]]);
          }
          break;
        }
      }
    }
    result.push([nav.nodeX[next]!, nav.nodeY[next]!, nav.nodeZ[next]!]);
    cur = next;
  }

  return result;
}

// ---------------------------------------------------------------------------
// Tactical Queries: findCover & findPerches
// ---------------------------------------------------------------------------

export interface FindCoverQuery {
  readonly from: Vec3Tuple;
  readonly against: Vec3Tuple;
  readonly radius?: number;
  readonly maxResults?: number;
  /** Eye height above feet for LOS checks (default `1.5`). */
  readonly eyeHeight?: number;
}

/**
 * Finds tactical cover spots within `radius` of `from` that break line-of-sight from `against`.
 * Sorted best-first by proximity to `from` and separation from `against`.
 */
export function findCover(
  nav: BakedNav,
  boxIndex: BoxIndex,
  query: FindCoverQuery,
): ScoredCoverSpot[] {
  const radius = query.radius ?? 12;
  const maxResults = query.maxResults ?? 8;
  const eyeH = query.eyeHeight ?? 1.5;
  const threatEye: Vec3Tuple = [query.against[0], query.against[1] + eyeH, query.against[2]];

  const scored: ScoredCoverSpot[] = [];

  for (let i = 0; i < nav.coverSpots.length; i++) {
    const spot = nav.coverSpots[i]!;
    if ((nav.nodeFlags[spot.node]! & NavNodeFlag.Reachable) === 0) continue;
    const d = flatDist(spot.p[0], spot.p[2], query.from[0], query.from[2]);
    if (d > radius) continue;
    if (Math.abs(spot.p[1] - query.from[1]) > 4.0) continue;

    const spotEye: Vec3Tuple = [spot.p[0], spot.p[1] + eyeH, spot.p[2]];
    // Cover MUST block line-of-sight from threat!
    if (hasSightLine(boxIndex, nav.terrain, threatEye, spotEye)) continue;

    const threatDist = flatDist(spot.p[0], spot.p[2], query.against[0], query.against[2]);
    // Bonus if the backing wall faces toward the threat
    const toThreatX = query.against[0] - spot.p[0];
    const toThreatZ = query.against[2] - spot.p[2];
    const tLen = Math.hypot(toThreatX, toThreatZ) || 1;
    const facingWallDot = (toThreatX / tLen) * spot.wallNormal[0] + (toThreatZ / tLen) * spot.wallNormal[1];
    const score = threatDist * 0.5 - d + facingWallDot * 2.0;

    scored.push({
      ...spot,
      distance: d,
      threatDistance: threatDist,
      score,
    });
  }

  scored.sort((a, b) => b.score - a.score);
  if (scored.length > maxResults) {
    scored.length = maxResults;
  }
  return scored;
}

export interface FindPerchesQuery {
  readonly watching: Vec3Tuple;
  readonly minRange?: number;
  readonly maxRange?: number;
  readonly minElevation?: number;
  readonly maxResults?: number;
  readonly eyeHeight?: number;
}

/**
 * Finds elevated sniper / overwatch perches within `[minRange, maxRange]` of `watching`
 * that have live clear line-of-sight to `watching` (respecting glass and broken boxes).
 */
export function findPerches(
  nav: BakedNav,
  boxIndex: BoxIndex,
  query: FindPerchesQuery,
): PerchSpot[] {
  const minRange = query.minRange ?? 4;
  const maxRange = query.maxRange ?? 65;
  const minElevation = query.minElevation ?? 0;
  const maxResults = query.maxResults ?? 16;
  const eyeH = query.eyeHeight ?? 1.5;
  const watchEye: Vec3Tuple = [query.watching[0], query.watching[1] + eyeH, query.watching[2]];

  const matches: Array<{ perch: PerchSpot; rank: number }> = [];

  for (let i = 0; i < nav.perches.length; i++) {
    const perch = nav.perches[i]!;
    if ((nav.nodeFlags[perch.node]! & NavNodeFlag.Reachable) === 0) continue;
    if (perch.elevation < minElevation) continue;
    const d = flatDist(perch.p[0], perch.p[2], query.watching[0], query.watching[2]);
    if (d < minRange || d > maxRange) continue;

    const perchEye: Vec3Tuple = [perch.p[0], perch.p[1] + eyeH, perch.p[2]];
    if (!hasSightLine(boxIndex, nav.terrain, perchEye, watchEye)) continue;

    const rank = perch.elevation * 2 - Math.abs(d - (minRange + maxRange) * 0.35) * 0.1;
    matches.push({ perch, rank });
  }

  matches.sort((a, b) => b.rank - a.rank);
  const limit = Math.min(maxResults, matches.length);
  const out: PerchSpot[] = new Array(limit);
  for (let i = 0; i < limit; i++) {
    out[i] = matches[i]!.perch;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Binary Serialization via @periberri/net (Build -> .pak -> Zero-Delay Load)
// ---------------------------------------------------------------------------

/**
 * Encodes `BakedNav` into a checksummed, versioned `@periberri/net` binary envelope (`PNAV`).
 */
export function encodeBakedNav(nav: BakedNav): Uint8Array {
  const w = new Writer(8192);
  w.bool(nav.is2D);
  w.u32(nav.brokenBoxes.length);

  w.u16(nav.grids.length);
  for (let gIdx = 0; gIdx < nav.grids.length; gIdx++) {
    const g = nav.grids[gIdx]!;
    w.f32(g.cellSize);
    w.f32(g.x0);
    w.f32(g.z0);
    w.u32(g.cols);
    w.u32(g.rows);
    w.bool(g.isTerrain);
    w.bool(g.isIndoor);
    w.u16(g.levels.length);
    for (let l = 0; l < g.levels.length; l++) {
      w.f32(g.levels[l]!);
    }
    const cellCount = g.cols * g.rows;
    for (let l = 0; l < g.nodeAt.length; l++) {
      const table = g.nodeAt[l]!;
      for (let c = 0; c < cellCount; c++) {
        w.i32(table[c]!);
      }
    }
  }

  w.u32(nav.nodeCount);
  for (let i = 0; i < nav.nodeCount; i++) w.f32(nav.nodeX[i]!);
  for (let i = 0; i < nav.nodeCount; i++) w.f32(nav.nodeY[i]!);
  for (let i = 0; i < nav.nodeCount; i++) w.f32(nav.nodeZ[i]!);
  for (let i = 0; i < nav.nodeCount; i++) w.u16(nav.nodeGrid[i]!);
  for (let i = 0; i < nav.nodeCount; i++) w.u16(nav.nodeLevel[i]!);
  for (let i = 0; i < nav.nodeCount; i++) w.i32(nav.nodeCell[i]!);
  w.rawBytes(nav.nodeFlags);
  w.rawBytes(nav.openMask);

  w.u32(nav.links.length);
  for (let i = 0; i < nav.links.length; i++) {
    const l = nav.links[i]!;
    w.i32(l.from);
    w.i32(l.to);
    w.f32(l.cost);
    w.u8(NAV_LINK_KIND_TO_CODE[l.kind]);
    w.i32(l.gateBoxIdx);
    w.u16(l.via.length);
    for (let v = 0; v < l.via.length; v++) {
      const pt = l.via[v]!;
      w.f32(pt[0]);
      w.f32(pt[1]);
      w.f32(pt[2]);
    }
  }

  w.u32(nav.coverSpots.length);
  for (let i = 0; i < nav.coverSpots.length; i++) {
    const c = nav.coverSpots[i]!;
    w.i32(c.node);
    w.f32(c.p[0]);
    w.f32(c.p[1]);
    w.f32(c.p[2]);
    w.f32(c.wallNormal[0]);
    w.f32(c.wallNormal[1]);
    w.f32(c.wallDist);
  }

  const perchKindToCode = (k: PerchSpot['kind']): number => (k === 'roof' ? 0 : k === 'window' ? 1 : 2);
  w.u32(nav.perches.length);
  for (let i = 0; i < nav.perches.length; i++) {
    const p = nav.perches[i]!;
    w.i32(p.node);
    w.f32(p.p[0]);
    w.f32(p.p[1]);
    w.f32(p.p[2]);
    w.f32(p.view[0]);
    w.f32(p.view[1]);
    w.f32(p.view[2]);
    w.f32(p.elevation);
    w.u8(perchKindToCode(p.kind));
  }

  const shapeHash = computeShapeHash(BAKED_NAV_SHAPE, BAKED_NAV_VERSION);
  return packEnvelope(BAKED_NAV_VERSION, shapeHash, w.viewBytes(), { magic: PNAV_MAGIC });
}

/**
 * Decodes a `BakedNav` binary envelope produced by `encodeBakedNav` with CRC32 & shape verification.
 */
export function decodeBakedNav(
  data: Uint8Array | ArrayBuffer,
  options?: { terrain?: TerrainData; boundBoxIndex?: BoxIndex },
): BakedNav {
  const shapeHash = computeShapeHash(BAKED_NAV_SHAPE, BAKED_NAV_VERSION);
  const env = unpackEnvelope(data, {
    magic: PNAV_MAGIC,
    version: BAKED_NAV_VERSION,
    shapeHash,
  });

  const r = new Reader(env.payload);
  const is2D = r.bool();
  const boxCount = r.u32();

  const gridCount = r.u16();
  const grids: NavGridDesc[] = new Array(gridCount);
  for (let gIdx = 0; gIdx < gridCount; gIdx++) {
    const cellSize = r.f32();
    const x0 = r.f32();
    const z0 = r.f32();
    const cols = r.u32();
    const rows = r.u32();
    const isTerrain = r.bool();
    const isIndoor = r.bool();
    const lvlCount = r.u16();
    const levels: number[] = new Array(lvlCount);
    for (let l = 0; l < lvlCount; l++) {
      levels[l] = r.f32();
    }
    const cellCount = cols * rows;
    const nodeAt: Int32Array[] = new Array(lvlCount);
    for (let l = 0; l < lvlCount; l++) {
      const arr = new Int32Array(cellCount);
      for (let c = 0; c < cellCount; c++) {
        arr[c] = r.i32();
      }
      nodeAt[l] = arr;
    }
    grids[gIdx] = { cellSize, x0, z0, cols, rows, isTerrain, isIndoor, levels, nodeAt };
  }

  const nodeCount = r.u32();
  const nodeX = new Float32Array(nodeCount);
  const nodeY = new Float32Array(nodeCount);
  const nodeZ = new Float32Array(nodeCount);
  const nodeGrid = new Uint16Array(nodeCount);
  const nodeLevel = new Uint16Array(nodeCount);
  const nodeCell = new Int32Array(nodeCount);

  for (let i = 0; i < nodeCount; i++) nodeX[i] = r.f32();
  for (let i = 0; i < nodeCount; i++) nodeY[i] = r.f32();
  for (let i = 0; i < nodeCount; i++) nodeZ[i] = r.f32();
  for (let i = 0; i < nodeCount; i++) nodeGrid[i] = r.u16();
  for (let i = 0; i < nodeCount; i++) nodeLevel[i] = r.u16();
  for (let i = 0; i < nodeCount; i++) nodeCell[i] = r.i32();
  const nodeFlags = r.rawBytes(nodeCount);
  const openMask = r.rawBytes(nodeCount);

  const linkCount = r.u32();
  const links: NavLink[] = new Array(linkCount);
  for (let i = 0; i < linkCount; i++) {
    const from = r.i32();
    const to = r.i32();
    const cost = r.f32();
    const kindCode = r.u8();
    const kind = CODE_TO_NAV_LINK_KIND[kindCode] ?? 'stairs';
    const gateBoxIdx = r.i32();
    const viaCount = r.u16();
    const via: Vec3Tuple[] = new Array(viaCount);
    for (let v = 0; v < viaCount; v++) {
      via[v] = [r.f32(), r.f32(), r.f32()];
    }
    links[i] = { from, to, cost, kind, via, gateBoxIdx };
  }

  const coverCount = r.u32();
  const coverSpots: CoverSpot[] = new Array(coverCount);
  for (let i = 0; i < coverCount; i++) {
    const node = r.i32();
    const p: Vec3Tuple = [r.f32(), r.f32(), r.f32()];
    const wallNormal: [number, number] = [r.f32(), r.f32()];
    const wallDist = r.f32();
    coverSpots[i] = { node, p, wallNormal, wallDist };
  }

  const perchCount = r.u32();
  const perches: PerchSpot[] = new Array(perchCount);
  for (let i = 0; i < perchCount; i++) {
    const node = r.i32();
    const p: Vec3Tuple = [r.f32(), r.f32(), r.f32()];
    const view: Vec3Tuple = [r.f32(), r.f32(), r.f32()];
    const elevation = r.f32();
    const kCode = r.u8();
    const kind: PerchSpot['kind'] = kCode === 0 ? 'roof' : kCode === 1 ? 'window' : 'ledge';
    perches[i] = { node, p, view, elevation, kind };
  }

  return new BakedNav({
    is2D,
    grids,
    nodeCount,
    nodeX,
    nodeY,
    nodeZ,
    nodeGrid,
    nodeLevel,
    nodeCell,
    nodeFlags,
    openMask,
    links,
    coverSpots,
    perches,
    boxCount,
    terrain: options?.terrain,
    boundBoxIndex: options?.boundBoxIndex,
  });
}

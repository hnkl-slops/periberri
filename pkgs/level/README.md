# `@periberri/level`

Level data, terrain and navigation. Scenes and prefabs are in `@periberri/core`.

## Modules

- **Plain-data Level IR (`types.ts`)**: `Solid`, `Finish`, `Glazing`, `Axle`, `MechanismDef` (sliding/hinge doors, lifts, spinners), `LadderDef`, `MapFloor`, `MapGround`, `TileLayer2D`, `LevelData`, and `buildLevelBoxIndex`.
- **Elliptical Terrain (`terrain.ts`)**: `buildTerrain` from elliptical height control points (`radiusX`, `radiusZ`, `height`, `flat`, `angle`), deterministic barycentric `terrainHeight`, `terrainNormal`, `rayTerrain`, and CCW indexed `buildTerrainMesh`.
- **Bakeable 2D & 3D Tactical Navigation (`nav.ts`)**: `bakeTacticalNav(level)` builds outdoor terrain grids, indoor multi-floor grids (linked via stairs, ladders, doorways, and breakable gates), and 2D tilemap grids. The 2D grid is four-way and only looks at solid tiles. It extracts tactical `CoverSpot`s and elevated `PerchSpot`s, serializes via `@periberri/net` (`encodeBakedNav` / `decodeBakedNav`), and provides A* `findPath`, live LOS-checked `findCover` / `findPerches`, and dynamic `markBoxBroken`.

## Usage

```ts
import {
  bakeTacticalNav,
  buildLevelBoxIndex,
  buildTerrain,
  findPath,
  type LevelData,
  type Solid,
} from '@periberri/level';

const solids: Solid[] = [
  { finish: 'concrete', min: [-6, 0, -0.5], max: [6, 3, 0.5] },
  { finish: 'wood', min: [8, 0, 4], max: [10, 1, 6] },
];

const courtyard: LevelData = {
  id: 'harbor_courtyard',
  size: 40,
  playArea: { x: [-20, 20], z: [-20, 20] },
  terrain: buildTerrain({ width: 40, depth: 40, spacing: 2 }),
  solids,
  spawns: [[0, 0, -5]],
  boxIndex: buildLevelBoxIndex(solids),
};

const nav = bakeTacticalNav(courtyard);

// The way around the wall
const route = findPath(nav, [0, 0, -5], [0, 0, 5]);
```

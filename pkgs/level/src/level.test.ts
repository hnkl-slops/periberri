import { describe, expect, it } from 'vitest';
import {
  TileFlag,
  bakeTacticalNav,
  buildLevelBoxIndex,
  buildTerrain,
  buildTerrainMesh,
  compileLevelSketch,
  decodeBakedNav,
  encodeBakedNav,
  findCover,
  findPath,
  findPerches,
  markBoxBroken,
  rayTerrain,
  sampleCubicBezierRoad,
  terrainHeight,
  type LevelData,
  type LevelSketch,
  type Solid,
} from './index.ts';

describe('@periberri/level — Terrain & Control Points', () => {
  it('evaluates elliptical control points with flat plateau and rotation deterministically', () => {
    const terrain = buildTerrain({
      width: 40,
      depth: 40,
      spacing: 1,
      baseHeight: 1,
      controlPoints: [
        {
          x: 0,
          z: 0,
          radiusX: 12,
          radiusZ: 6,
          height: 8,
          flat: 0.4,
          angle: Math.PI / 4,
        },
      ],
    });

    // Center sits on flat plateau: baseHeight (1) + height (8) = 9
    expect(terrainHeight(terrain, 0, 0)).toBeCloseTo(9, 4);
    // Point inside plateau along rotated major axis
    expect(terrainHeight(terrain, 2, 2)).toBeCloseTo(9, 2);
    // Far corner outside ellipse returns baseHeight
    expect(terrainHeight(terrain, -19, -19)).toBeCloseTo(1, 4);

    // Along rotated major axis (cos45, sin45) at distance 8 vs minor axis (-sin45, cos45) at distance 8
    const majorH = terrainHeight(terrain, 8 * Math.SQRT1_2, 8 * Math.SQRT1_2);
    const minorH = terrainHeight(terrain, -8 * Math.SQRT1_2, 8 * Math.SQRT1_2);
    expect(majorH).toBeGreaterThan(minorH);
    expect(minorH).toBeCloseTo(1, 4);
  });

  it('intersects sloped terrain with rayTerrain and builds consistent triangulated mesh', () => {
    const terrain = buildTerrain({
      width: 20,
      depth: 20,
      spacing: 2,
      controlPoints: [{ x: 0, z: 0, radiusX: 8, radiusZ: 8, height: 6, flat: 0.2 }],
    });

    // Straight downward ray onto hilltop at (0, 0) where height = 6
    const hitDist = rayTerrain(terrain, [0, 20, 0], [0, -1, 0], 50);
    expect(hitDist).toBeCloseTo(14, 2);

    // Ray pointing away misses
    expect(rayTerrain(terrain, [0, 20, 0], [0, 1, 0], 50)).toBe(Infinity);

    const mesh = buildTerrainMesh(terrain);
    const cols = 20 / 2 + 1; // 11
    expect(mesh.vertexCount).toBe(cols * cols);
    expect(mesh.triangleCount).toBe((cols - 1) * (cols - 1) * 2);
    expect(mesh.indices.length).toBe(mesh.triangleCount * 3);

    // Every vertex normal points upward (+Y) and matches terrainHeight
    for (let i = 0; i < mesh.vertexCount; i++) {
      const vx = mesh.positions[i * 3]!;
      const vy = mesh.positions[i * 3 + 1]!;
      const vz = mesh.positions[i * 3 + 2]!;
      const ny = mesh.normals[i * 3 + 1]!;
      expect(ny).toBeGreaterThan(0);
      expect(vy).toBeCloseTo(terrainHeight(terrain, vx, vz), 4);
    }
  });
});

describe('@periberri/level — Level Sketch Compiler', () => {
  it('compiles sloped terrain, auto-foundation multi-floor building, rotated annex, and cubic Bezier road', () => {
    const sketch: LevelSketch = {
      id: 'hillside-town',
      size: 60,
      depth: 60,
      terrain: {
        spacing: 2,
        baseHeight: 0,
        controlPoints: [{ x: -10, z: 0, radiusX: 22, radiusZ: 22, height: 6, flat: 0.2 }],
      },
      buildings: [
        {
          id: 'main-hall',
          x: 0,
          z: 0,
          width: 12,
          depth: 10,
          floors: 2,
          floorHeight: 3.2,
          openings: [
            { wall: 'south', floor: 0, offset: 0, width: 2.0, height: 2.4, kind: 'door' },
            { wall: 'south', floor: 1, offset: 0, width: 3.0, height: 1.6, sill: 0.9, kind: 'window', glass: true },
          ],
          rooms: [
            { name: 'office', floor: 0, x: [-5.5, 0], z: [-4.5, 0], walls: ['east', 'south'], doorWall: 'south' },
          ],
          shafts: [
            { kind: 'stairs', x: 3.5, z: 0, width: 2.2, depth: 5.0, fromFloor: 0, toFloor: 1, direction: 'north' },
          ],
        },
        {
          id: 'angled-kiosk',
          x: 16,
          z: -12,
          width: 6,
          depth: 4,
          angle: Math.PI / 6,
          floors: 1,
          floorHeight: 3.0,
        },
      ],
      roads: [
        {
          id: 'main-avenue',
          width: 6,
          sampleSpacing: 5,
          nodes: [
            { p: [-25, 15], out: [-10, 22] },
            { p: [25, 15], in: [10, 8] },
          ],
        },
      ],
      spawns: [[0, 6, 12]],
    };

    const level = compileLevelSketch(sketch);
    expect(level.terrain).toBeDefined();
    expect(level.boxIndex).toBeDefined();
    expect(level.solids.length).toBeGreaterThan(25);

    // Auto-foundation reaches below lowest corner ground under main-hall (sloped hill!)
    const hLeft = terrainHeight(level.terrain!, -6, 0);
    const hRight = terrainHeight(level.terrain!, 6, 0);
    expect(hLeft).toBeGreaterThan(hRight); // sloped!

    const foundation = level.solids.find(
      (s) => s.finish === 'concrete' && s.min[0] <= -5.9 && s.max[0] >= 5.9 && s.min[1] < hRight,
    );
    expect(foundation).toBeDefined();
    expect(foundation!.min[1]).toBeLessThanOrEqual(hRight);

    // Stair flight solids generated
    const stairs = level.solids.filter((s) => s.map?.kind === 'flight');
    expect(stairs.length).toBeGreaterThanOrEqual(8);

    // Breakable glass window generated and marked sight-through in BoxIndex
    const glassIdx = level.solids.findIndex((s) => s.finish === 'glass' && s.breakable);
    expect(glassIdx).toBeGreaterThanOrEqual(0);
    expect(level.boxIndex!.glass[glassIdx]).toBe(1);

    // Sliding door mechanism generated for ground-floor door
    expect(level.mechanisms?.some((m) => m.kind === 'slidingDoor')).toBe(true);

    // Cubic Bezier road sampled every ~5m
    const roadGround = level.mapGround?.find((g) => g.kind === 'road');
    expect(roadGround).toBeDefined();
    expect(roadGround!.points.length).toBeGreaterThanOrEqual(9);
    for (let i = 1; i < roadGround!.points.length; i++) {
      const a = roadGround!.points[i - 1]!;
      const b = roadGround!.points[i]!;
      const segLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
      expect(segLen).toBeGreaterThan(3.5);
      expect(segLen).toBeLessThan(6.5);
    }

    // Direct helper test on straight 20m road -> 5 samples (0, 5, 10, 15, 20)
    const straight = sampleCubicBezierRoad({
      width: 4,
      nodes: [{ p: [0, 0] }, { p: [20, 0] }],
    });
    expect(straight.length).toBe(5);
    expect(straight[0]).toEqual([0, 0]);
    expect(straight[4]).toEqual([20, 0]);
  });
});

describe('@periberri/level — Bakeable 2D & 3D Tactical Navigation', () => {
  it('bakes multi-floor 3D nav (stairs, ladders, cover, perches), round-trips binary via @periberri/net, and handles markBoxBroken', () => {
    // Build a 24x24 arena with:
    // - A dividing wall with a breakable glass pane in the middle (x = 0)
    // - A cover pillar at (-5, 0, 0)
    // - An elevated platform at y = 3.2 (x: 4..10, z: -4..4) reachable via a ladder at x = 4, z = 0
    const solids: Solid[] = [
      // Dividing wall south half (solid)
      { finish: 'concrete', min: [-0.4, 0, -12], max: [0.4, 3.2, -1.5] },
      // Breakable glass barrier across central gap (index 1!)
      { finish: 'glass', min: [-0.2, 0, -1.5], max: [0.2, 2.5, 1.5], breakable: true },
      // Dividing wall north half (solid)
      { finish: 'concrete', min: [-0.4, 0, 1.5], max: [0.4, 3.2, 12] },
      // Cover wall on west side
      { finish: 'concrete', min: [-6.5, 0, -2], max: [-5.5, 2.2, 2] },
      // Elevated sniper platform (roof / perch) on east side at y = 3.2
      { finish: 'concrete', min: [4, 0, -4], max: [10, 3.2, 4] },
    ];

    const boxIndex = buildLevelBoxIndex(solids, 2);
    const level: LevelData = {
      id: 'tactical-arena',
      size: 24,
      depth: 24,
      playArea: { x: [-12, 12], z: [-12, 12] },
      solids,
      ladders: [
        { p: [4, 0, 0], yaw: -Math.PI / 2, height: 3.2, width: 1.0 },
      ],
      spawns: [
        [-8, 0, 0],
        [2, 0, 0],
      ],
      pickups: [[-2, 0, 0]],
      boxIndex,
    };

    const baked = bakeTacticalNav(level, { cellSize: 1.0, perchMinElevation: 2.5 });
    expect(baked.nodeCount).toBeGreaterThan(100);
    expect(baked.coverSpots.length).toBeGreaterThan(0);
    expect(baked.perches.length).toBeGreaterThan(0);

    // Binary encode -> decode round-trip via @periberri/net PNAV envelope
    const bytes = encodeBakedNav(baked);
    const loaded = decodeBakedNav(bytes, { boundBoxIndex: boxIndex });
    expect(loaded.nodeCount).toBe(baked.nodeCount);
    expect(loaded.links.length).toBe(baked.links.length);
    expect(loaded.coverSpots.length).toBe(baked.coverSpots.length);
    expect(loaded.perches.length).toBe(baked.perches.length);

    // Path up ladder onto elevated platform at y = 3.2
    const climbPath = findPath(loaded, [2, 0, 0], [7, 3.2, 0]);
    expect(climbPath.length).toBeGreaterThan(2);
    expect(climbPath[climbPath.length - 1]![1]).toBeCloseTo(3.2, 1);

    // Initially the dividing wall + intact breakable barrier blocks west (-3, 0, 0) -> east (2, 0, 0)
    const blockedPath = findPath(loaded, [-3, 0, 0], [2, 0, 0]);
    expect(blockedPath).toHaveLength(0);

    // Shatter the breakable barrier (solid index 1) dynamically!
    markBoxBroken(loaded, boxIndex, 1);
    expect(boxIndex.removed[1]).toBe(1);
    expect(loaded.isBoxBroken(1)).toBe(true);

    // Now path routes straight through the broken barrier!
    const openPath = findPath(loaded, [-3, 0, 0], [2, 0, 0]);
    expect(openPath.length).toBeGreaterThan(2);

    // Cover query: from (-7, 0, 0) hiding against threat at (-2, 0, 0) -> behind west cover wall (-6.5..-5.5)
    const covers = findCover(loaded, boxIndex, {
      from: [-7, 0, 0],
      against: [-2, 0, 0],
      radius: 6,
    });
    expect(covers.length).toBeGreaterThan(0);
    expect(covers[0]!.p[0]).toBeLessThan(-6);

    // Perch query: elevated platform overlooks (-2, 0, 0) (glass is sight-through & broken)
    const perches = findPerches(loaded, boxIndex, {
      watching: [-2, 0, 0],
      minRange: 4,
      maxRange: 20,
    });
    expect(perches.length).toBeGreaterThan(0);
    expect(perches[0]!.p[1]).toBeCloseTo(3.2, 1);
  });

  it('bakes 2D TileLayer2D levels and routes around solid tile walls', () => {
    // 8x6 tile grid with a vertical wall at col 3 (rows 0..3) leaving gap at rows 4..5
    const width = 8;
    const height = 6;
    const tiles = new Uint16Array(width * height);
    const flags = new Uint8Array(width * height);
    for (let r = 0; r <= 3; r++) {
      tiles[r * width + 3] = 1;
      flags[r * width + 3] = TileFlag.Solid;
    }

    const level2d: LevelData = {
      id: 'dungeon-room',
      size: 8,
      depth: 6,
      playArea: { x: [0, 8], z: [0, 6] },
      solids: [],
      spawns: [[1.5, 0, 1.5]],
      tileLayers: [{ name: 'walls', width, height, tileSize: 1, tiles, flags, collidable: true }],
    };

    const nav2d = bakeTacticalNav(level2d);
    expect(nav2d.is2D).toBe(true);
    expect(nav2d.nodeCount).toBe(width * height - 4);
    expect(nav2d.coverSpots.length).toBeGreaterThan(0);

    const path = findPath(nav2d, [1.5, 0, 1.5], [6.5, 0, 1.5]);
    expect(path.length).toBeGreaterThan(5);
    // Must detour south around row 4 (z >= 4)
    expect(path.some((pt) => pt[2] >= 4.0)).toBe(true);

    // Binary round-trip also works for 2D nav
    const decoded2d = decodeBakedNav(encodeBakedNav(nav2d));
    expect(decoded2d.is2D).toBe(true);
    expect(findPath(decoded2d, [1.5, 0, 1.5], [6.5, 0, 1.5]).length).toBe(path.length);
  });

  it('links outdoor terrain grid to indoor multi-floor building via doorway and stairs', () => {
    const level = compileLevelSketch({
      id: 'terrain-indoor-nav',
      size: 40,
      depth: 40,
      terrain: {
        spacing: 2,
        baseHeight: 0,
        controlPoints: [{ x: 14, z: 14, radiusX: 8, radiusZ: 8, height: 3, flat: 0.2 }],
      },
      buildings: [
        {
          id: 'outpost',
          x: 0,
          z: 0,
          width: 12,
          depth: 10,
          floors: 2,
          floorHeight: 3.2,
          baseY: 0,
          openings: [
            { wall: 'south', floor: 0, offset: 0, width: 2.4, height: 2.4, kind: 'door' },
            { wall: 'south', floor: 1, offset: -2, width: 3.0, height: 1.6, sill: 0.9, kind: 'window', glass: true },
          ],
          shafts: [
            { kind: 'stairs', x: 3.5, z: 0, width: 2.2, depth: 5.0, fromFloor: 0, toFloor: 1, direction: 'north' },
          ],
        },
      ],
      spawns: [[0, 0, 10]],
    });

    const nav = bakeTacticalNav(level, { cellSize: 1.0, terrainCellSize: 2.0 });
    expect(nav.grids.length).toBeGreaterThanOrEqual(2);
    expect(nav.links.some((l) => l.kind === 'doorway')).toBe(true);
    expect(nav.links.some((l) => l.kind === 'stairs')).toBe(true);

    // Route from outdoors (0, 0, 10) -> through south doorway -> indoors -> up stairs -> 2nd floor (-2, 3.2, 2)!
    const route = findPath(nav, [0, 0, 10], [-2, 3.2, 2]);
    expect(route.length).toBeGreaterThan(4);
    expect(route[route.length - 1]![1]).toBeCloseTo(3.2, 1);

    // Elevated indoor window perches overlook outdoor spawn at (0, 0, 10)
    const windowPerches = findPerches(nav, level.boxIndex!, {
      watching: [0, 0, 10],
      minRange: 3,
      maxRange: 30,
    });
    expect(windowPerches.length).toBeGreaterThan(0);
  });

  it('compiles SketchSkybridge and routes multi-floor paths across skybridges on both flat and terrain levels', () => {
    const makeSkybridgeSketch = (withTerrain: boolean): LevelSketch => ({
      id: withTerrain ? 'skybridge-terrain' : 'skybridge-flat',
      size: 44,
      depth: 32,
      ...(withTerrain
        ? {
            terrain: {
              spacing: 2,
              baseHeight: 0,
              controlPoints: [{ x: 0, z: 0, radiusX: 20, radiusZ: 14, height: 0, flat: 0.9 }],
            },
          }
        : {}),
      buildings: [
        {
          id: 'west_tower',
          x: -9,
          z: 0,
          width: 10,
          depth: 12,
          floors: 2,
          floorHeight: 3.2,
          baseY: 0,
          openings: [
            { wall: 'south', floor: 0, offset: 0, width: 2.6, height: 2.4, kind: 'door', mechanism: false },
          ],
          shafts: [
            { kind: 'stairs', x: -2.2, z: 0, width: 2.2, depth: 5.0, fromFloor: 0, toFloor: 1, direction: 'north' },
          ],
        },
        {
          id: 'east_tower',
          x: 9,
          z: 0,
          width: 10,
          depth: 12,
          floors: 2,
          floorHeight: 3.2,
          baseY: 0,
          openings: [
            { wall: 'south', floor: 0, offset: 0, width: 2.6, height: 2.4, kind: 'door', mechanism: false },
          ],
        },
      ],
      skybridges: [
        {
          id: 'central_skybridge',
          fromBuilding: 'west_tower',
          toBuilding: 'east_tower',
          floor: 1,
          width: 2.6,
          railingHeight: 1.05,
        },
      ],
      spawns: [[-9, 0, 10]],
    });

    for (const withTerrain of [false, true]) {
      const level = compileLevelSketch(makeSkybridgeSketch(withTerrain));
      // Skybridge deck at y = 3.2 spanning x = [-4, 4]
      const deck = level.solids.find(
        (s) => Math.abs(s.max[1] - 3.2) < 0.05 && s.min[0] <= -3.9 && s.max[0] >= 3.9,
      );
      expect(deck).toBeDefined();
      expect(level.mapGround?.some((g) => g.kind === 'walk')).toBe(true);

      const nav = bakeTacticalNav(level, { cellSize: 1.0, terrainCellSize: 2.0 });
      // Route from street outside west_tower -> open ground door -> stairs -> Floor 1 -> skybridge -> east_tower Floor 1!
      const route = findPath(nav, [-9, 0, 10], [9, 3.2, 0]);
      expect(route.length).toBeGreaterThan(8);
      expect(route[route.length - 1]![0]).toBeGreaterThan(6);
      expect(route[route.length - 1]![1]).toBeCloseTo(3.2, 1);
      // Must actually traverse the street gap (-3..+3) at elevation y = 3.2
      expect(route.some((pt) => pt[0] > -2 && pt[0] < 2 && Math.abs(pt[1] - 3.2) < 0.2)).toBe(true);
    }
  });
});

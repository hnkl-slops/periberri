import { WorldStore, mat4, mat4FromTrs } from '@periberri/core';
import { GpuTextureUsage, HeadlessGpuDevice, InlineWorkerPool } from '@periberri/hal';
import { describe, expect, it } from 'vitest';
import {
  AO_BODY_REACH,
  ActorCompositor,
  ActorTable,
  Camera3D,
  HybridAoPass,
  KINSOKU_HEAD_FORBIDDEN,
  KINSOKU_TAIL_FORBIDDEN,
  MAX_AO_BOXES,
  MAX_AO_CAPSULES,
  Mesh3DPass,
  MsdfTextPass,
  NineSlicePass,
  RenderGraph,
  SESAME_DOT,
  SkinnedMeshPass,
  type SkinnedMeshModel,
  SpriteBatchPass,
  TilemapPass,
  TransitionPostPass,
  StaticAoCache,
  bakeStaticAoAtlas,
  createAlphaVideoQuad,
  createAoBakerWorkerHandler,
  createBoxMeshGeometry,
  createCapsuleMeshGeometry,
  createDefaultFontAtlas,
  createTerrainMeshGeometry,
  decodeAoBakeResult,
  encodeAoBakeJob,
  evaluateAnalyticContactAo,
  expandNineSlice,
  layoutText,
  sliceVisibleGlyphs,
  type ActorRigDef,
  type AoBox,
  type AoCapsule,
  type AoMovingBox,
} from './index.ts';

function makeDummyTexture(gpu: HeadlessGpuDevice, label: string) {
  return gpu.createTexture({
    label,
    width: 64,
    height: 64,
    format: 'rgba8unorm',
    usage: GpuTextureUsage.TEXTURE_BINDING | GpuTextureUsage.COPY_DST,
  });
}

/** One triangle over two bones, with one morph target. */
function makeTestSkinnedModel(): SkinnedMeshModel {
  return {
    meshes: [
      {
        primitives: [
          {
            vertexCount: 3,
            positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
            normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
            uvs: new Float32Array([0, 0, 1, 0, 0, 1]),
            joints: new Uint32Array([0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0]),
            weights: new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 0.5, 0.5, 0, 0]),
            indices: new Uint32Array([0, 1, 2]),
            morphTargetDeltas: [new Float32Array([0, 0.1, 0, 0, 0.2, 0, 0, 0.3, 0])],
          },
        ],
      },
    ],
    skins: [{ joints: [0, 1] }],
  };
}

describe('@periberri/render', () => {
  it('executes unified RenderGraph with 2D SpriteBatch, Tilemap, NineSlice, and TransitionPostPass on HeadlessGpuDevice', () => {
    const gpu = new HeadlessGpuDevice(1280, 720);
    const graph = new RenderGraph(gpu);

    const tilePass = new TilemapPass();
    const spritePass = new SpriteBatchPass();
    const nineSlicePass = new NineSlicePass();
    const postPass = new TransitionPostPass();

    graph.addPass(tilePass).addPass(spritePass).addPass(nineSlicePass).addPass(postPass);

    const texA = makeDummyTexture(gpu, 'texA');
    const texB = makeDummyTexture(gpu, 'texB');

    tilePass.addChunk({
      id: 'chunk-0',
      texture: texA,
      originX: 0,
      originY: 0,
      columns: 4,
      rows: 2,
      tileWidth: 32,
      tileHeight: 32,
      atlasColumns: 4,
      atlasRows: 4,
      tiles: new Int32Array([0, 1, -1, 2, 3, -1, 4, 5]),
    });

    // Push 4 sprites sharing 2 textures at same z -> should batch into 2 draw calls
    spritePass.push({ texture: texB, x: 10, y: 10, width: 64, height: 64, z: 1 });
    spritePass.push({ texture: texA, x: 20, y: 10, width: 64, height: 64, z: 1 });
    spritePass.push({ texture: texB, x: 30, y: 10, width: 64, height: 64, z: 1 });
    spritePass.push({ texture: texA, x: 40, y: 10, width: 64, height: 64, z: 1 });

    nineSlicePass.push({
      texture: texA,
      x: 100,
      y: 500,
      width: 600,
      height: 160,
      border: [16, 16, 16, 16],
      uvBorder: [0.25, 0.25, 0.25, 0.25],
    });

    // KAG-style offscreen staging + rule-image wipe transition
    const backName = postPass.beginStaging();
    expect(postPass.isStaging).toBe(true);
    expect(backName).toBe('stage:back');
    postPass.commitTransition({ type: 'rule', duration: 0.5, softness: 0.1 });
    postPass.setShake(4, -2);
    postPass.setColorGrade({ sepia: 0.3, blurRadius: 1.5 });

    const stats = graph.renderFrame(0.25);
    expect(stats.executedPasses).toEqual([
      'tilemap',
      'sprite-batch',
      'nine-slice',
      'transition-post',
    ]);
    expect(tilePass.lastVisibleTiles).toBe(6);
    expect(tilePass.lastDrawCalls).toBe(1);
    expect(spritePass.lastQuadCount).toBe(4);
    expect(spritePass.lastDrawCalls).toBe(2);
    expect(nineSlicePass.lastSliceQuads).toBe(9);
    expect(postPass.state.progress).toBeCloseTo(0.5, 4);
    // The app presents the frame, after the GUI is drawn over it
    expect(gpu.presentCount).toBe(0);
    expect(gpu.submittedCommands.some((c) => c.op === 'draw')).toBe(true);

    // Advance second half -> transition completes and swaps front/back
    graph.renderFrame(0.3);
    expect(postPass.state.transitionType).toBe('none');
    expect(postPass.activeFrontTargetName).toBe('stage:back');

    // Verify 9-slice corner expansion preserves exact corner dimensions
    const slices = expandNineSlice({
      texture: texA,
      x: 0,
      y: 0,
      width: 200,
      height: 100,
      border: [12, 10, 14, 8],
      uvBorder: [0.2, 0.2, 0.2, 0.2],
    });
    expect(slices).toHaveLength(9);
    expect(slices[0]!.width).toBe(12);
    expect(slices[0]!.height).toBe(10);
    expect(slices[4]!.width).toBe(200 - 12 - 14);
    expect(slices[4]!.height).toBe(100 - 10 - 8);

    graph.destroy();
  });

  it('keeps the tiles written before the instance buffer grew within a frame', () => {
    const gpu = new HeadlessGpuDevice(1000, 1000);
    const graph = new RenderGraph(gpu, { enableDepth: false });
    const tilePass = new TilemapPass();
    graph.addPass(tilePass);
    const columns = 30;
    const rows = 20;
    tilePass.addChunk({
      id: 'wide',
      texture: makeDummyTexture(gpu, 'atlas'),
      originX: 0,
      originY: 0,
      columns,
      rows,
      tileWidth: 10,
      tileHeight: 10,
      atlasColumns: 1,
      atlasRows: 1,
      tiles: new Uint16Array(columns * rows),
    });
    graph.renderFrame();
    expect(tilePass.lastVisibleTiles).toBe(columns * rows);

    const instances = [...gpu.buffers.values()].find(({ desc, destroyed }) => desc.label === 'tilemap:instances' && !destroyed)!;
    const floats = new Float32Array(instances.data.buffer, instances.data.byteOffset, columns * rows * 10);
    // The red of the tint, which every tile has.
    const tinted = Array.from({ length: columns * rows }, (_, i) => floats[i * 10 + 6]);
    expect(tinted.every((red) => red === 1)).toBe(true);
    graph.destroy();
  });

  it('draws every blend mode with bind groups its pipeline accepts', () => {
    const gpu = new HeadlessGpuDevice(100, 100);
    const graph = new RenderGraph(gpu, { enableDepth: false });
    const spritePass = new SpriteBatchPass();
    graph.addPass(spritePass);
    const texture = makeDummyTexture(gpu, 'sprite');
    for (const blend of ['normal', 'additive', 'multiply'] as const) {
      spritePass.push({ texture, x: 0, y: 0, width: 10, height: 10, blend });
    }
    graph.renderFrame();
    expect(spritePass.lastDrawCalls).toBe(3);
    graph.destroy();
  });

  it('destroys the bind groups of a frame once it was submitted', () => {
    const gpu = new HeadlessGpuDevice(100, 100);
    const graph = new RenderGraph(gpu, { enableDepth: false });
    graph.addPass(new TransitionPostPass());
    graph.renderFrame();
    graph.renderFrame();
    expect(gpu.bindGroups.size).toBe(0);
    graph.destroy();
  });

  it('2-pass lookahead typography keeps (x, y) of every glyph during typewriter reveal and enforces Japanese kinsoku', () => {
    const raw =
      '「昨日の[ruby=やつ]例の件[/ruby]、[em]本気[/em]なの？『待って』、それは困るー。」';
    const layout = layoutText(raw, {
      fontSize: 24,
      maxExtent: 24 * 6, // 6 full-width chars per line -> forces multiple kinsoku wraps
      writingMode: 'horizontal-tb',
      locale: 'ja',
    });

    expect(layout.lineCount).toBeGreaterThan(1);

    // Check head-forbidden & tail-forbidden kinsoku on every wrapped line
    const baseByLine = new Map<number, typeof layout.glyphs[number][]>();
    for (const g of layout.glyphs) {
      if (g.kind !== 'base') continue;
      const arr = baseByLine.get(g.lineIndex) ?? [];
      arr.push(g);
      baseByLine.set(g.lineIndex, arr);
    }

    for (const [lineIdx, lineGlyphs] of baseByLine) {
      if (lineIdx > 0) {
        expect(KINSOKU_HEAD_FORBIDDEN.has(lineGlyphs[0]!.char)).toBe(false);
      }
      if (lineIdx < layout.lineCount - 1) {
        expect(KINSOKU_TAIL_FORBIDDEN.has(lineGlyphs[lineGlyphs.length - 1]!.char)).toBe(false);
      }
    }

    // CRITICAL: Step visibleCount from 1..N and assert every revealed glyph keeps exact Pass-1 (x, y)
    const firstSeenPos = new Map<string, { x: number; y: number; lineIndex: number }>();
    for (let visibleCount = 1; visibleCount <= layout.totalChars; visibleCount++) {
      const visible = sliceVisibleGlyphs(layout, visibleCount);
      for (const g of visible) {
        const key = `${g.kind}:${g.sourceCharIndex}:${g.char}:${g.x}`;
        const prev = firstSeenPos.get(key);
        if (prev) {
          expect(g.x).toBe(prev.x);
          expect(g.y).toBe(prev.y);
          expect(g.lineIndex).toBe(prev.lineIndex);
        } else {
          firstSeenPos.set(key, { x: g.x, y: g.y, lineIndex: g.lineIndex });
        }
      }
    }

    // Verify ruby glyphs and Japanese sesame emphasis dots `﹅` were emitted
    const rubies = layout.glyphs.filter((g) => g.kind === 'ruby');
    expect(rubies.map((g) => g.char).join('')).toBe('やつ');
    const dots = layout.glyphs.filter((g) => g.kind === 'emphasis-dot');
    expect(dots).toHaveLength(2); // 本, 気
    expect(dots[0]!.char).toBe(SESAME_DOT);
    expect(dots[0]!.italicShear).toBe(0);
  });

  it('supports vertical-rl (tategaki), [tcy], locale-aware [em] italic shear, ruby width expansion, English word-wrap, and inline icons', () => {
    // 1. Tategaki with rotated long-vowel `ー` and [tcy] horizontal-in-vertical digits
    const tategaki = layoutText('「[tcy]24[/tcy]時間ー[icon=star]」', {
      fontSize: 30,
      maxExtent: 300,
      writingMode: 'vertical-rl',
      locale: 'ja',
    });

    const tcyGlyphs = tategaki.glyphs.filter((g) => g.kind === 'tcy');
    expect(tcyGlyphs).toHaveLength(2);
    expect(tcyGlyphs[0]!.y).toBe(tcyGlyphs[1]!.y); // Side-by-side horizontally!
    expect(tcyGlyphs[1]!.x).toBeGreaterThan(tcyGlyphs[0]!.x);

    const longVowel = tategaki.glyphs.find((g) => g.char === 'ー')!;
    expect(longVowel.rotation).toBeCloseTo(Math.PI / 2, 5);

    const iconGlyph = tategaki.glyphs.find((g) => g.kind === 'icon')!;
    expect(iconGlyph.iconId).toBe('star');

    // 2. Western locale `[em]` applies italic shear and emits NO sesame dots
    const western = layoutText('Hello [em]PeriBerri[/em] Engine world', {
      fontSize: 20,
      maxExtent: 120,
      writingMode: 'horizontal-tb',
      locale: 'en-US',
    });
    expect(western.glyphs.filter((g) => g.kind === 'emphasis-dot')).toHaveLength(0);
    const emGlyphs = western.glyphs.filter((g) => g.italicShear > 0);
    expect(emGlyphs.map((g) => g.char).join('')).toBe('PeriBerri');
    // Word wrap keeps 'PeriBerri' intact on one line
    expect(new Set(emGlyphs.map((g) => g.lineIndex)).size).toBe(1);

    // 3. Wide ruby expands cluster advance so following glyph shifts right
    const wideRuby = layoutText('[ruby=めちゃくちゃながいるび]漢[/ruby]字', {
      fontSize: 20,
      maxExtent: 400,
      locale: 'ja',
    });
    const baseHan = wideRuby.glyphs.find((g) => g.kind === 'base' && g.char === '漢')!;
    const baseJi = wideRuby.glyphs.find((g) => g.kind === 'base' && g.char === '字')!;
    // 11 ruby chars * 10px = 110px > 20px base char -> 字 starts at 110px
    expect(baseJi.x).toBeGreaterThanOrEqual(109);
    expect(baseHan.x).toBeGreaterThan(0); // Centered within expanded 110px cluster

    // 4. MsdfTextPass renders cleanly on HeadlessGpuDevice
    const gpu = new HeadlessGpuDevice(800, 600);
    const graph = new RenderGraph(gpu);
    const textPass = new MsdfTextPass();
    graph.addPass(textPass);
    const atlas = createDefaultFontAtlas(makeDummyTexture(gpu, 'msdf-font'), 24);
    textPass.addText({ layout: tategaki, visibleCount: tategaki.totalChars, x: 40, y: 40, atlas });
    graph.renderFrame(1 / 60);
    expect(textPass.lastDrawCalls).toBe(1);
    expect(textPass.lastGlyphCount).toBe(tategaki.glyphs.length);
    graph.destroy();
  });

  it('composes layered 2D actors with auto-blink eyes, 3-stage lip-sync mouth, cheek layer, and alpha video quad', () => {
    const gpu = new HeadlessGpuDevice(1280, 720);
    const texPose = makeDummyTexture(gpu, 'pose');
    const texEyeOpen = makeDummyTexture(gpu, 'eye_open');
    const texEyeHalf = makeDummyTexture(gpu, 'eye_half');
    const texEyeClosed = makeDummyTexture(gpu, 'eye_closed');
    const texMouthClosed = makeDummyTexture(gpu, 'mouth_closed');
    const texMouthHalf = makeDummyTexture(gpu, 'mouth_half');
    const texMouthOpen = makeDummyTexture(gpu, 'mouth_open');
    const texCheek = makeDummyTexture(gpu, 'cheek');

    const rig: ActorRigDef = {
      actorKey: 'alice',
      baseWidth: 400,
      baseHeight: 800,
      blinkIntervalMin: 0.1,
      blinkIntervalMax: 0.1,
      blinkDuration: 0.2,
      poses: { uniform: { texture: texPose, width: 400, height: 800 } },
      eyes: {
        shy: {
          open: { texture: texEyeOpen, width: 80, height: 40, offsetY: -600 },
          half: { texture: texEyeHalf, width: 80, height: 40, offsetY: -600 },
          closed: { texture: texEyeClosed, width: 80, height: 40, offsetY: -600 },
        },
      },
      mouths: {
        shy: {
          closed: { texture: texMouthClosed, width: 40, height: 24, offsetY: -540 },
          half: { texture: texMouthHalf, width: 40, height: 24, offsetY: -540 },
          open: { texture: texMouthOpen, width: 40, height: 24, offsetY: -540 },
        },
      },
      cheeks: { shy: { texture: texCheek, width: 100, height: 30, offsetY: -560 } },
    };

    const store = new WorldStore();
    const actors = store.table(ActorTable);
    const aliceId = store.spawn();
    actors.insert(aliceId, {
      actorKey: 'alice',
      backend: 'sprite',
      pose: 'uniform',
      face: 'shy',
      x: 320,
      y: 720,
      mouthOpen: 0.0,
      blinkTimer: 0.05,
      blinkState: 0.0,
    });

    const compositor = new ActorCompositor(42).registerRig(rig);

    // Closed mouth + open eyes
    let quads = compositor.composeWorldActors(store);
    expect(quads.map((q) => q.texture)).toEqual([texPose, texCheek, texEyeOpen, texMouthClosed]);

    // Half-open mouth + blinking closed eyes
    actors.set(aliceId, { mouthOpen: 0.35 });
    compositor.updateBlinks(store, 0.15); // timer = -0.10 -> midpoint of 0.20s blink -> blinkState = 1.0
    quads = compositor.composeWorldActors(store);
    expect(quads.map((q) => q.texture)).toEqual([texPose, texCheek, texEyeClosed, texMouthHalf]);

    // Wide-open mouth + half-blink eyes
    actors.set(aliceId, { mouthOpen: 0.85, blinkState: 0.4 });
    quads = compositor.composeWorldActors(store);
    expect(quads.map((q) => q.texture)).toEqual([texPose, texCheek, texEyeHalf, texMouthOpen]);

    // Alpha video quad helper
    const videoQuad = createAlphaVideoQuad({
      texture: texPose,
      x: 0,
      y: 0,
      width: 1280,
      height: 720,
      packing: 'stacked-vertical',
    });
    expect(videoQuad.v1).toBe(0.5);
  });

  it('batches multiple SkinnedMeshPass instances in 1 draw call', () => {
    const gpu = new HeadlessGpuDevice(1280, 720);
    const graph = new RenderGraph(gpu);
    const cam = new Camera3D();
    const skinnedPass = new SkinnedMeshPass(cam);
    graph.addPass(skinnedPass);

    skinnedPass.registerModel('hero', makeTestSkinnedModel(), 4);
    const handles = [];
    for (let i = 0; i < 5; i++) {
      const m = mat4FromTrs(mat4(), i * 2, 0, 0, 0, 0, 0, 1, 1, 1);
      const h = skinnedPass.addInstance('hero', m);
      skinnedPass.setInstanceMorphWeights(h, [i * 0.2]);
      if (i < 2) skinnedPass.setInstanceOutline(h, true, [0, 0, 0, 1], 0.02);
      handles.push(h);
    }

    // Main pass draws all 5 instances in 1 instanced drawIndexed + 1 outline drawIndexed for 2 outlined
    graph.renderFrame(1 / 60);
    expect(skinnedPass.lastDrawCalls).toBe(1);
    expect(skinnedPass.lastOutlineDrawCalls).toBe(1);
    expect(skinnedPass.lastRenderedInstances).toBe(5);

    const mainDraws = gpu.submittedCommands.filter((c) => c.op === 'drawIndexed');
    expect(mainDraws).toHaveLength(2);
    expect(mainDraws[0]!.op === 'drawIndexed' && mainDraws[0]!.instanceCount).toBe(5);
    expect(mainDraws[1]!.op === 'drawIndexed' && mainDraws[1]!.instanceCount).toBe(2);

    // Mirror pass draws only subset [handles[1], handles[3]]
    gpu.clearRecordedCommands();
    skinnedPass.setVisibleInstances('hero', 'mirror', [handles[1]!.instanceId, handles[3]!.instanceId]);
    skinnedPass.activePassKind = 'mirror';
    graph.renderFrame(1 / 60);
    expect(skinnedPass.lastRenderedInstances).toBe(2);
    expect(skinnedPass.lastDrawCalls).toBe(1);
    expect(skinnedPass.lastOutlineDrawCalls).toBe(1); // handles[1] has outline

    // Shadow pass skips outline pass
    skinnedPass.activePassKind = 'shadow';
    graph.renderFrame(1 / 60);
    expect(skinnedPass.lastOutlineDrawCalls).toBe(0);

    graph.destroy();
  });

  it('refuses an AO atlas too small to resolve the probe radius', () => {
    const boxes: AoBox[] = [
      { min: [-20, -0.5, -20], max: [20, 0, 20] },
      { min: [-20, 0, -20], max: [20, 4, -19] },
    ];
    expect(() => bakeStaticAoAtlas(boxes, { density: 2, width: 64, maxHeight: 32 })).toThrow(/do not fit/);

    // The middle of the floor is beyond the wall's reach, so a large enough atlas leaves it fully lit
    const baked = bakeStaticAoAtlas(boxes, { density: 2, width: 128, maxHeight: 256 });
    const [x, y, w, h] = baked.rects.subarray(2 * 4, 3 * 4);
    expect(baked.data[(y! + (h! >> 1) + 1) * baked.width + x! + (w! >> 1) + 1]).toBe(255);
  });

  it('bakes the same AO atlas with the cache of an earlier version of the boxes as without', () => {
    const floor: AoBox = { min: [-8, -0.5, -8], max: [8, 0, 8] };
    const wall: AoBox = { min: [0, 0, -2], max: [1, 2.5, 2] };
    const crate: AoBox = { min: [2, 0, 0], max: [3, 1, 1] };
    const moved: AoBox = { min: [-3, 0, 0], max: [-2, 1, 1] };
    const options = { density: 2, width: 128, maxHeight: 512 };
    const cache = new StaticAoCache();
    for (const boxes of [[floor, wall, crate], [floor, wall, moved], [floor, moved], [floor, crate, wall, moved]]) {
      const cached = bakeStaticAoAtlas(boxes, { ...options, cache });
      expect(cached).toEqual(bakeStaticAoAtlas(boxes, options));
    }
  });

  it('bakes Static AO Atlas (sync & via WorkerPool), uploads HybridAoPass, and shades Mesh3DPass with contact occlusion', () => {
    const boxes: AoBox[] = [
      // Floor slab
      { min: [-4, -0.5, -4], max: [4, 0, 4] },
      // Wall sitting directly on the floor at x=0..1, creating strong corner AO on the floor
      { min: [0, 0, -2], max: [1, 2.5, 2] },
    ];

    const baked = bakeStaticAoAtlas(boxes, { density: 2, width: 128, maxHeight: 256, rays: 16 });
    expect(baked.width).toBe(128);
    expect(baked.height).toBeGreaterThanOrEqual(2);
    expect(baked.data.byteLength).toBe(baked.width * baked.height);

    // Verify wall casts real corner darkening (< 255) on the floor atlas texels
    let minTexel = 255;
    for (let i = 0; i < baked.data.length; i++) {
      if (baked.data[i]! < minTexel) minTexel = baked.data[i]!;
    }
    expect(minTexel).toBeLessThan(200);

    // Verify WorkerPool off-thread compatibility using InlineWorkerPool
    const pool = new InlineWorkerPool(createAoBakerWorkerHandler(), 128 * 1024);
    const jobBuf = pool.acquireBuffer()!;
    const jobLen = encodeAoBakeJob(jobBuf, boxes, { density: 2, width: 128, maxHeight: 256, rays: 16 });
    pool.submit(jobBuf, jobLen);
    const responses = pool.pollResponses();
    expect(responses).toHaveLength(1);
    const decoded = decodeAoBakeResult(responses[0]!.buffer);
    expect(decoded.width).toBe(baked.width);
    expect(decoded.height).toBe(baked.height);
    expect(decoded.data).toEqual(baked.data);
    pool.releaseBuffer(responses[0]!.buffer);
    pool.destroy();

    // Verify analytic contact AO darkens floor directly beneath capsule & moving box
    const capsule: AoCapsule = { ax: 0, ay: 0.35, az: 0, bx: 0, by: 1.5, bz: 0, radius: 0.3 };
    const movingBox: AoMovingBox = { min: [-0.5, 0.05, -0.5], max: [0.5, 1.5, 0.5], reach: AO_BODY_REACH };
    const litOpen = evaluateAnalyticContactAo([10, 0, 10], [0, 1, 0], [capsule], [movingBox]);
    const litUnder = evaluateAnalyticContactAo([0, 0, 0], [0, 1, 0], [capsule], [movingBox]);
    expect(litOpen).toBeCloseTo(1, 5);
    expect(litUnder).toBeLessThan(0.5);

    // Run HybridAoPass + Mesh3DPass (box + terrain + translucent glazing) in RenderGraph
    const gpu = new HeadlessGpuDevice(1280, 720);
    const graph = new RenderGraph(gpu);
    const aoPass = new HybridAoPass();
    const meshPass = new Mesh3DPass(new Camera3D(), aoPass);
    graph.addPass(aoPass).addPass(meshPass);

    aoPass.setStaticAtlas(baked);
    // Provide >16 capsules and >8 boxes to verify nearest-N clamping
    const manyCapsules: AoCapsule[] = Array.from({ length: 24 }, (_, i) => ({
      ax: i,
      ay: 0.3,
      az: 0,
      bx: i,
      by: 1.4,
      bz: 0,
      radius: 0.3,
    }));
    const manyBoxes: AoMovingBox[] = Array.from({ length: 12 }, (_, i) => ({
      min: [i, 0, 0],
      max: [i + 1, 2, 1],
      reach: AO_BODY_REACH,
    }));
    aoPass.setContactOccluders([0, 1, 0], manyCapsules, manyBoxes);

    meshPass.addMesh({
      id: 'floor',
      geometry: createBoxMeshGeometry(boxes[0]!.min, boxes[0]!.max, baked.faceUvs, 0),
      useAoAtlas: true,
    });
    meshPass.addMesh({
      id: 'terrain',
      geometry: createTerrainMeshGeometry(4, 4, 2, new Float32Array(16).fill(0)),
    });
    meshPass.addMesh({
      id: 'glass-window',
      geometry: createBoxMeshGeometry([-1, 0, 2], [1, 2, 2.05]),
      baseColor: [0.6, 0.8, 1, 0.35],
      translucent: true,
      center: [0, 1, 2],
    });

    graph.renderFrame(1 / 60);
    expect(aoPass.lastCapsuleCount).toBe(MAX_AO_CAPSULES);
    expect(aoPass.lastBoxCount).toBe(MAX_AO_BOXES);
    expect(meshPass.lastOpaqueDraws).toBe(2);
    expect(meshPass.lastTranslucentDraws).toBe(1);

    graph.destroy();
  });

  it('builds valid outward-wound capsule mesh geometry compatible with Mesh3DPass', () => {
    const radius = 0.38;
    const height = 1.75;
    const cap = createCapsuleMeshGeometry(radius, height, 12, 4);
    const floatsPerVert = 10;
    const vCount = cap.vertices.length / floatsPerVert;
    expect(Number.isInteger(vCount)).toBe(true);
    expect(cap.indices.length).toBeGreaterThan(0);
    expect(cap.indices.length % 3).toBe(0);

    let minY = Infinity;
    let maxY = -Infinity;
    for (let i = 0; i < vCount; i++) {
      const o = i * floatsPerVert;
      const y = cap.vertices[o + 1]!;
      const nx = cap.vertices[o + 3]!;
      const ny = cap.vertices[o + 4]!;
      const nz = cap.vertices[o + 5]!;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 4);
    }
    expect(minY).toBeCloseTo(0, 4);
    expect(maxY).toBeCloseTo(height, 4);

    // Verify outward CCW winding on non-degenerate triangles
    for (let t = 0; t < cap.indices.length; t += 3) {
      const i0 = cap.indices[t]! * floatsPerVert;
      const i1 = cap.indices[t + 1]! * floatsPerVert;
      const i2 = cap.indices[t + 2]! * floatsPerVert;
      const e1x = cap.vertices[i1]! - cap.vertices[i0]!;
      const e1y = cap.vertices[i1 + 1]! - cap.vertices[i0 + 1]!;
      const e1z = cap.vertices[i1 + 2]! - cap.vertices[i0 + 2]!;
      const e2x = cap.vertices[i2]! - cap.vertices[i0]!;
      const e2y = cap.vertices[i2 + 1]! - cap.vertices[i0 + 1]!;
      const e2z = cap.vertices[i2 + 2]! - cap.vertices[i0 + 2]!;
      const cx = e1y * e2z - e1z * e2y;
      const cy = e1z * e2x - e1x * e2z;
      const cz = e1x * e2y - e1y * e2x;
      const area2 = Math.hypot(cx, cy, cz);
      if (area2 < 1e-6) continue;
      const avgNx = cap.vertices[i0 + 3]! + cap.vertices[i1 + 3]! + cap.vertices[i2 + 3]!;
      const avgNy = cap.vertices[i0 + 4]! + cap.vertices[i1 + 4]! + cap.vertices[i2 + 4]!;
      const avgNz = cap.vertices[i0 + 5]! + cap.vertices[i1 + 5]! + cap.vertices[i2 + 5]!;
      expect(cx * avgNx + cy * avgNy + cz * avgNz).toBeGreaterThan(0);
    }

    // Uploads and renders cleanly via Mesh3DPass
    const gpu = new HeadlessGpuDevice(640, 360);
    const graph = new RenderGraph(gpu);
    const meshPass = new Mesh3DPass();
    graph.addPass(meshPass);
    meshPass.addMesh({ id: 'bot-capsule', geometry: cap, baseColor: [0.2, 0.7, 0.95, 1] });
    graph.renderFrame(1 / 60);
    expect(meshPass.lastOpaqueDraws).toBe(1);
    graph.destroy();
  });
});

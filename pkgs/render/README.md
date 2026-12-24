# `@periberri/render`

- **`RenderGraph`** runs WGSL passes over `@periberri/hal`'s `GpuDevice`: WebGPU in the browser, `wgpu` in native builds, and `HeadlessGpuDevice` in tests.
- **`Scene3DRenderer`** draws a 3D scene graph through a `RenderGraph` of its own.

The examples use `SpriteBatchPass` in `examples/04-mini-arena`, `SpriteBatchPass`, `TilemapPass` and `TransitionPostPass` in `examples/06-meme-quest`, and `Scene3DPass` in `examples/05-urban-deathmatch`, all of them both in the browser and natively on macOS. The other passes have been run only in tests, against `HeadlessGpuDevice`. Expect problems with them on a real GPU.

## `Scene3DRenderer` (`scene3dRenderer.ts`, `scene3dPass.ts`)

Create it, then call `attachGpu(gpu)`. Until then `render()` updates the scene and its statistics without drawing.

- Meshes, instanced meshes, skinned meshes, sprites and line segments.
- One draw for all opaque skinned meshes that share geometry, material, joints and weights, such as the bodies of a crowd. Share these objects between the nodes to profit from it.
- One sun, an ambient light and up to 8 point lights.
- Glass, sky and see-through-wall materials, distance fog, and outlines.
- Baked and contact ambient occlusion.
- No shadow maps, normal maps, text or post-processing.

## `SceneView3D` (`sceneView3d.ts`)

Draws the entities of a `WorldStore`. Give `sceneTables3D` to `defineGame`, and scene files can hold `Environment3D`, `Camera3DLens`, `PointLight3D` and `Mesh3D`. Call `sync()` each frame, then render `view.scene` with `view.camera`. `Mesh3D` draws a box, sphere, cylinder or plane; it does not load model files.

## `RenderGraph`

- **`RenderGraph` (`graph.ts`)**: Composable ordered `RenderPass` pipeline with managed offscreen render targets, shared depth buffer, and automatic resize propagation. A pass hands what it creates for one frame to `ctx.afterSubmit`, which destroys it once the commands were submitted.
- **Unified `Actor` Store & 2D Layered Compositor (`actor.ts`)**:
  - `ActorTable` (`defineTable('periberri.actors', ...)`): schema shared by 2D sprites and `@periberri/audio` lip-sync. Rows can be marked `'vrm'`, but nothing draws them.
  - `ActorCompositor`: deterministic auto-blink (`Rng`), layered standing-art resolution (pose, cheek, open/half/closed eyes, brows, 3-stage lip-sync mouth, extras).
- **2D & PostFX Passes (`passes2d.ts`, `shaders.ts`)**:
  - `SpriteBatchPass`: instanced `Float32Array` quad batching sorted by `(z, blend, texture)`.
  - `TilemapPass`: viewport-culled chunked instanced tilemaps.
  - `NineSlicePass`: unstretched-corner 9-slice UI panels.
  - `TransitionPostPass`: KAG-style offscreen `back` staging + universal rule-image wipe, crossfade, screen shake, sepia, monochrome, tint, and blur WGSL pass.
- **2-Pass Lookahead Japanese Typography (`textLayout.ts`)**:
  - Pass 1 (`layoutText`) pre-computes all glyph `(x, y)` positions, head/tail Japanese kinsoku, English word-wrap, `[ruby=...]` width expansion, `'vertical-rl'` tategaki rotation & `[tcy]`, locale-aware `[em]` (sesame dots `﹅` in `'ja'`, italic shear in Western locales), and inline icons.
  - Pass 2 (`sliceVisibleGlyphs` / `MsdfTextPass`) filters by `visibleCount` without moving glyphs already placed.
  - There is no font atlas generator. `createDefaultFontAtlas` is a placeholder without real glyphs, so supply your own MSDF atlas.
- **3D Passes (`passes3d.ts`, `hybridAo.ts`)**:
  - `Mesh3DPass`: level boxes, heightfield terrain, and back-to-front sorted translucent glazing.
  - `SkinnedMeshPass`: instanced skinning + morph targets (`storage<read>` bone/morph buffers indexed via `@builtin(instance_index)` -> `batchSlot`), per-view visibility lists (`'main' | 'mirror' | 'shadow'`; there is no mirror camera or shadow map behind them), and instanced toon outlines.
  - `HybridAoPass`: pure-TS static box AO atlas baker (`bakeStaticAoAtlas` + `WorkerPool` handler) producing an `r8unorm` atlas combined with analytic WGSL contact occlusion for up to 16 nearest capsules and 8 moving boxes.

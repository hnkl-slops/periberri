# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

The package manager is pnpm.
No linter or formatter is configured.

```bash
pnpm install

# Type-check the four tsconfigs in order
pnpm typecheck

# All tests
pnpm test

# One file
./node_modules/.bin/vitest run pkgs/core/src/core.test.ts

# Filter by test name
./node_modules/.bin/vitest run pkgs/core -t "mulberry"

# The Rust workspace in native/
pnpm check:rust
pnpm test:rust

# The tests of periberri-gui, which the command above leaves out
cargo test --manifest-path native/Cargo.toml -p periberri-gui --features gui-native

# The Tauri backend of the Studio
cargo test --manifest-path pkgs/app/src-tauri/Cargo.toml

# The Studio frontend alone
pnpm studio:dev
pnpm studio:build

# The Studio as a Tauri app
pnpm studio:tauri
pnpm studio:tauri:build

# Landing page and documentation site
pnpm website:dev
pnpm website:build

# Run the tests of one project the way the Studio does
node node_modules/vitest/vitest.mjs run --root examples/04-mini-arena --config $PWD/pkgs/app/scripts/projectTests.config.ts

# Build the .pak files and generated sources of a project
node pkgs/builder/scripts/buildProject.mjs examples/05-urban-deathmatch

# Build the Web bundle of 05
node examples/05-urban-deathmatch/tools/buildWebBundle.mjs

# Build the Web bundle of 05 and serve it with its room server
pnpm --filter @periberri/example-urban-deathmatch dev:online

# Turn a game project into a macOS .app, with the settings in its periberri.yaml
cargo run --manifest-path pkgs/app/src-tauri/Cargo.toml --no-default-features -- build examples/04-mini-arena --mode release --target macos
```

The `.mjs` scripts import `.ts` sources directly.
They need Node.js 22.18 or later.

`pnpm check:rust` and `pnpm test:rust` do not cover the Tauri backend of the Studio.
That backend is not a member of the Cargo workspace in `native/`.

`pnpm studio:dev` always uses port 1420.
The dev server keeps the scripts for previews in memory once it has used them.
Restart it after changing `bundleProjectPreview.mjs` or a file that it imports, such as those of `@periberri/builder`.

## Where documents and code disagree

`architecture.md` describes the design as it is implemented.
`researches/2026-12-20-pelican-engine-design.md` is the original design and includes plans that are not implemented.
Check the code and the configuration files for what is implemented.

## Overview

The pnpm workspace consists of `pkgs/*` and `examples/*`.
`native/` is a separate Cargo workspace.

- Everything in `pkgs/` except `app` and `website` is a game engine package.
- `pkgs/app` is PeriBerri Studio, the editor.
- `pkgs/website` is the landing page and documentation site.
- `examples/` holds game projects that use the engine.
- `native/` holds the Rust crates that bridge to the OS and drivers.

### Packages have no build step

`exports` in each `package.json` points straight at the `.ts` files in `src/`.
Imports include the `.ts` extension.

Each of these files has its own resolution of `@periberri/*`.

```text
tsconfig.base.json
pkgs/app/tsconfig.json
pkgs/website/tsconfig.json
pkgs/app/scripts/engineAliases.ts
pkgs/app/vite.config.ts
pkgs/website/vite.config.ts
pkgs/app/scripts/bundleProjectPreview.mjs
pkgs/app/src/monaco/setupMonacoTypeScript.ts
```

When adding a package, add it to `paths` in the tsconfigs and to the Monaco mapping.
Also add it to `include` in the root `tsconfig.json`.
When adding a subpath such as `@periberri/core/store`, check every file above and `exports` of the package.

### Two JSX runtimes

`jsxImportSource` in the root tsconfig is `@periberri/gui`.
A `.tsx` file in an engine package or in `examples/` is in-game UI.

In the tsconfigs of `pkgs/app` and `pkgs/website`, `jsxImportSource` is `react`.

### Engine layers

- `@periberri/hal` is the interface over platform differences.
- `@periberri/fetch` holds the classes of the Fetch Standard that `hal.net.fetch` takes and returns.
  Import them from it directly in each file that uses them. Native builds rewrite only such imports.
- `@periberri/core`, `@periberri/net` and `@periberri/asset` handle state, serialization and asset loading.
- `@periberri/render`, `@periberri/gui`, `@periberri/audio`, `@periberri/dialogue`, `@periberri/level` and `@periberri/ai` are the subsystems.
- `@periberri/novel` and `@periberri/platform` are higher-level parts and optional extensions.
- `@periberri/addons-*` add file formats such as glTF and VRM. The packages above do not import them.
- `@periberri/builder` is used only at build time and in tests.
  Its index runs in browsers too. Files that need `node:fs` are imported by subpath, such as `@periberri/builder/projectScenes`.
- `@periberri/testing` runs a game in a test, without a window. It needs `node:fs`, so only tests import it.

`dependencies` in each `package.json` lists the dependencies between packages.

`WorldStore` in `@periberri/core` holds the game state.
Schemas are defined with `defineResource` and `defineTable`.
A `Table` stores its columns as TypedArrays, and changes are detected through `changedTick`.
`ActionMapStack` resolves physical input into logical actions.
`FixedLoop` is the fixed-timestep loop.

`@periberri/render` draws through `GpuDevice` of `@periberri/hal`.
This applies to both `RenderGraph` and `Scene3DRenderer`.
`examples/05-urban-deathmatch` draws with `Scene3DRenderer`.
Its HUD is drawn by `GpuGuiRenderer` of `@periberri/gui` on the same canvas as the 3D scene.

`yoga-layout` computes the layout of `@periberri/gui`.
It loads WebAssembly with a top-level await.
Bundles that include `@periberri/gui` must be output as ES modules.
`yoga-layout` does not run in native builds made by Perry.
There, the Yoga in `native/periberri-gui` computes the layout.
`yogaLayout.ts` turns the tree into a sequence of numbers, and `yogaSolver.ts` solves it.
Staging a native build replaces `yogaSolver.ts` with `yogaSolver.native.ts`.
The order of those numbers is defined in both `yogaSpec.ts` and `native/periberri-gui/src/layout.rs`.

`GpuGuiRenderer` draws the GUI through `GpuDevice`.
`GuiPanel3D` draws the GUI into a texture and puts it on a panel in a `Scene3D`.
Implementations of `GuiTextRasterizer` draw the text.
The browser one uses Canvas 2D, and the native one uses `native/periberri-gui`.

`.pbtalk` is the format for dialogue scripts.
`@periberri/dialogue` parses it and runs its bytecode.
The LSP is `@periberri/dialogue/lsp` in the same package.

### HAL backends

`@periberri/hal/web` uses WebGPU and Web Audio in the browser.

`@periberri/hal/native` uses the native implementation only when it is given FFI bindings.
Otherwise it falls back to the `Headless*` implementations.
`perry.nativeLibrary` in this file declares the bindings for the window, input and GPU.

```text
native/periberri-wgpu/package.json
```

This file declares the bindings for the layout and text of `@periberri/gui`.

```text
native/periberri-gui/package.json
```

This file declares the bindings for HTTP and WebSocket.

```text
native/periberri-fetch/package.json
```

This file declares the bindings for the sound output.

```text
native/periberri-audio/package.json
```

All four declare macOS, Windows, Linux and iOS as their targets.

Tests run in the node environment.
Use `HeadlessGpuDevice` to test code that uses the GPU.

### Game projects

`periberri.yaml` sits at the root of a project.
`entryScript` names the startup script.
`entryScene` names the `.scene.yaml` that opens first.
Data goes into `content/<group>/` and code into `src/`.
A game that is not split has only the group `main`.
Scenes, prefabs and UI layers are `.scene.yaml`, `.prefab.yaml` and `.ui.tsx`.
Assets are named by their path from the root of the project, such as `content/main/assets/images/car.png`.
This file defines the folders and checks them in builds.
Take the place of a file from it instead of writing the path again.

```text
pkgs/builder/src/projectLayout.ts
```

`pipeline` lists scripts that make assets, as steps.
The `*.gen.ts` files in `.periberri/` are generated.

The live preview of the Studio bundles a project with this script.

```text
pkgs/app/scripts/bundleProjectPreview.mjs
```

The script reads `entryScript`.
It accepts unsaved editor contents as overlays.
The page has the engine, the game and the boot code in a script each, and only those whose files changed are bundled again.
Web builds have one script.
`tools/buildWebBundle.mjs` of 05 uses the same script.
On the dev server, the Vite middleware `/__periberri_preview` calls it.
In Tauri, the Rust backend starts it with node.

The startup script is written as `export default defineGame({...})`.
`defineGame` is in `@periberri/core`.

The runner, not the game, creates the canvas and the HAL and calls `app.run(hal)`.
A game draws only through `hal.gpu`.
`GpuCanvas` of `@periberri/gui` is a canvas on top of it, for games that draw shapes and text by themselves.
A game may use only globals that every platform has. Previews and builds check this with `pkgs/app/scripts/checkGameGlobals.mjs`.

The Studio pauses with `app.paused` and advances one frame with `app.stepFrame`.
The World State panel shows `app.store`.
The match of 05 runs in a worker with a store of its own, so its players and projectiles are not shown there.
The state of a game that creates its own `WorldStore` is not shown.

### Tests of a project

Run Tests in the Studio runs the `*.test.ts` and `*.test.tsx` files of a project with this configuration.

```text
pkgs/app/scripts/projectTests.config.ts
```

The project needs no `node_modules/` and no Vitest configuration of its own.
`pkgs/app/src/monaco/vitestTypes.ts` gives the editor the types of `vitest`.

An installed Studio keeps the examples outside the repository.
Their tests must not read files of the repository by a relative path.
They start their game with `startGame` of `@periberri/testing`, or load only its scenes with `loadProject`.

### Native builds

Native builds compile the TypeScript of the game ahead of time with `perry compile`.
They draw through `wgpu` in `native/periberri-wgpu`.

This script stages the compiler input in `.periberri/native-build/`.

```text
pkgs/app/scripts/stageNativeProject.mjs
```

Run Native and the Release tab of the Studio call it from this file.

```text
pkgs/app/src-tauri/src/lib.rs
```

`launch_native_preview` handles Run Native, and `run_perry_compile` handles builds from the Release tab and from `periberri-studio build`.
The command is in this file.

```text
pkgs/app/src-tauri/src/build_command.rs
```

The Release tab and the command read the settings of a build from `periberri.yaml` with `resolveBuildSettings` of `@periberri/builder`.
Desktop games draw their own title bar with `pkgs/app/scripts/nativeTitleBar/`, which staging puts around the game.
`display.desktop.titleBar` says whether it is over the picture or has a space of its own.
Compiled objects and the outputs of `pipeline` are kept in the folder that `build.cacheDir` names, by default `.periberri/cache/`.

Staging fails for a game that imports `@periberri/hal/web`.
A worker is imported as `./name.worker.ts?worker&inline`. Staging rewrites that import for Perry.
01, 04, 05 and 06 are confirmed to run natively on macOS.
02 is confirmed only to start.
On Linux, 04 and 05 have run on Debian 13 for arm64, under X11 with a software Vulkan driver.

### Studio

The frontend uses React 19, Tailwind CSS v4 and valtio.
Its state is in this file.

```text
pkgs/app/src/state/studioStore.ts
```

Calls to Rust go through this file.

```text
pkgs/app/src/bridge/tauriBridge.ts
```

It also has the fallbacks for running outside Tauri.

The Studio watches the folder of the open project and takes over what other programs change in it.
It tells its own writes from theirs by `project.disk.texts`, the text of each file as last read or written.
Code that reads or writes the folder runs in `queueDiskTask` and keeps that record up to date.

```text
pkgs/app/src/state/projectDiskRecord.ts
pkgs/app/src/state/externalChanges.ts
```

Edits of `.ui.tsx` files go into the undo history of the open scene, through `commitSceneEdit`.

One scene at a time is open in the Scene tab, as `project.scene`. The others are text in `project.files`.
`switchScene` changes which one it is, and the preview starts in it.

Entities without an `id` in a scene file get one only while the project is open.
Saving leaves those ids out and keeps the order of the file.

The Rust side starts the Node.js scripts for previews and builds from this file.

```text
pkgs/app/src-tauri/src/engine.rs
```

`pnpm studio:tauri` uses the scripts in the repository, the `node` on the machine and the `perry` in `pkgs/app/node_modules/`.
`build.perryDir` in `periberri.yaml` names the folder of another Perry for a project.
An app built with `pnpm studio:tauri:build` unpacks and uses the archive it carries.
This file decides what goes into the archive.

```text
pkgs/app/scripts/packEngine.mjs
```

On macOS the archive also holds Perry and the compiled `periberri-wgpu`, `periberri-gui`, `periberri-audio` and `periberri-fetch`.
When adding an npm package that the scripts or the engine load, add it to `NPM_ROOTS`.
Node.js only strips the types from the TypeScript the scripts import.
`constructor(private x)` and `enum` do not work there.

`pkgs/app/src/components/` holds the React components of the Studio, both the reusable parts and the panes built from them.

`pkgs/website` embeds `@periberri/app` through `embed.tsx`.

### Native crates

All crates use the Rust 2024 edition.
Implementations that need external crates or SDKs are behind features.
`wgpu-native` of `periberri-wgpu` enables wgpu and winit.
`gui-native` of `periberri-gui` enables Yoga and cosmic-text.
`audio-native` of `periberri-audio` enables cpal, lewton and web-audio-api, which mixes the sound of native games.
`fetch-native` of `periberri-fetch` enables hyper and tungstenite.
The tests of `periberri-gui` run only with `--features gui-native`, and those of the mixer of `periberri-audio` only with `--features audio-native`.
C ABI exports are written with `#[unsafe(no_mangle)]`.

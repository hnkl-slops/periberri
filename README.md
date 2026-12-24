# PeriBerri Engine

A game engine for TypeScript, and PeriBerri Studio, the editor that goes with it.
3D games, 2D games and visual novels are all built the same way.

The same TypeScript code runs in two places:

- **In the browser**, drawn with WebGPU.
- **As a macOS, Windows or Linux app**, compiled ahead of time with [Perry](https://www.perryts.com/) and drawn with `wgpu`. Windows builds have so far only been run in Wine. Linux builds have been run on Debian 13 for arm64, under X11 with a software Vulkan driver.

PeriBerri is under development. The API and the file formats change without notice.

## Try it

You need Node.js and pnpm. Development uses Node.js 24.

```bash
pnpm install
```

### Open PeriBerri Studio

This also needs the Rust toolchain.

```bash
pnpm studio:tauri
```

The first screen creates a project from a template, or opens the folder of one.

To look around without Rust, run the Studio in a browser. Nothing you edit there is written to disk.

```bash
pnpm studio:dev
```

### Build an app

Open `04-mini-arena` in the Studio and build it in the Release tab. It builds for the system the Studio runs on. The Studio also [builds from the command line and in CI](pkgs/app/README.md#build-from-the-command-line-and-in-ci).

- **macOS** needs Apple's Command Line Tools. `xcode-select --install` installs them.
- **Windows** needs Visual Studio or its [Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/) with the workload "Desktop development with C++". They have a [licence of their own](https://visualstudio.microsoft.com/license-terms/).
- **Linux** needs the packages [listed for the Studio](pkgs/app/README.md#build-on-linux).

A Studio started from this repository also needs the Perry CLI. On Linux only such a Studio builds games.

## What a game looks like

A game is made of scenes and a script.

- **Scenes** say what is where. You can edit them in the Studio or in a text editor.
- **The script** says how things move. It is written in TypeScript.
- **`periberri.yaml`**, at the root of the project, names the scene and the script to start with.

Game state lives in `app.store`. The World State tab in the Studio shows it while the game runs.

## What works

| | Browser | macOS or Windows app |
| :--- | :--- | :--- |
| 3D and 2D drawing | Yes | Yes |
| In-game UI written in TSX | Yes | Yes |
| `.pbtalk` dialogue scripts | Yes | Not tested |
| Keyboard and mouse | Yes | Yes |
| Sound | Yes | Yes, heard on macOS only |
| Online play | Yes | No |

A game that uses the browser canvas directly cannot become an app.

Games can also be built for iOS from a Mac, with the Studio run from source. So far they have run in the simulator only. See [pkgs/app](./pkgs/app).

## TBD

These are planned and do not work yet.

- Builds for Android
- Gamepads and peer connections in native builds, and touch outside iOS
- Converting images, 3D models, fonts and audio at build time. For now they are packed as they are
- Loading `.pak` files automatically. For now the game has to read them
- Steam features, such as achievements and cloud saves

[architecture.md](./architecture.md) (in Japanese) describes the design as it is implemented, and what is missing.

## Packages

### Foundation

| Package | Role |
| :--- | :--- |
| [`core`](./pkgs/core) | Game state, scenes, behaviors, input mapping and the fixed-step loop |
| [`hal`](./pkgs/hal) | The layer that hides the differences between browser, native and tests |
| [`fetch`](./pkgs/fetch) | `Headers`, `Request`, `Response` and the other classes of the Fetch Standard, for `hal.net.fetch` |
| [`asset`](./pkgs/asset) | Reading, writing and encrypting `.pak` files |
| [`net`](./pkgs/net) | The binary format for saves and network messages, and rooms for online play |

### Parts of a game

| Package | Role |
| :--- | :--- |
| [`render`](./pkgs/render) | 3D rendering, render passes and Japanese typesetting |
| [`gui`](./pkgs/gui) | In-game UI written in TSX |
| [`audio`](./pkgs/audio) | Sound synthesis, music, voices and placed effects |
| [`dialogue`](./pkgs/dialogue) | Parsing and running `.pbtalk` scripts, with completion and diagnostics for editors |
| [`novel`](./pkgs/novel) | Visual novel screens, backlog, saves and scene replay |
| [`level`](./pkgs/level) | Level data, terrain and pathfinding |
| [`ai`](./pkgs/ai) | Decision making for NPCs |
| [`platform`](./pkgs/platform) | An interface to the features of game stores |

### Addons

A game that needs one imports it. The engine does not depend on them.

| Package | Role |
| :--- | :--- |
| [`addons-gltf`](./pkgs/addons-gltf) | Reading GLB files |
| [`addons-vrm`](./pkgs/addons-vrm) | VRM characters |

### Tools

| Package | Role |
| :--- | :--- |
| [`app`](./pkgs/app) | PeriBerri Studio |
| [`builder`](./pkgs/builder) | Asset packing, translation CSV and type generation |
| [`testing`](./pkgs/testing) | Running a game in a test without a window, and clicking what its screen shows |
| [`website`](./pkgs/website) | The website and documentation |

`native/` holds the Rust crates for native builds. See [native/README.md](./native/README.md).

## Development

```bash
# Type checking and tests
pnpm typecheck
pnpm test

# Check and test native/
pnpm check:rust
pnpm test:rust

# Tests for the Rust side of the Studio
cargo test --manifest-path pkgs/app/src-tauri/Cargo.toml

# Website
pnpm website:dev
```

[CLAUDE.md](./CLAUDE.md) explains how the code is organized and the conventions it follows.

## License

[MIT](./LICENSE). `pkgs/addons-vrm` follows parts of [`@pixiv/three-vrm`](https://github.com/pixiv/three-vrm), which has [its own notice](./pkgs/addons-vrm/LICENSE-three-vrm).

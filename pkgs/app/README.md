# `@periberri/app` — PeriBerri Studio

PeriBerri Studio is the desktop editor for PeriBerri projects.
The interface is built with React 19, Tailwind CSS v4 and valtio. The backend is a Tauri v2 app in Rust, under `src-tauri/`.

## Screens

### Projects

Opens a project folder, or creates one from a template: Blank, Visual novel, 2D canvas or 3D scene.
It also lists the folders under `examples/`.
The list of projects opened before lasts until you close the Studio.
The Environment section shows the versions of the build tools it found.
It lists Rust and Cargo only when the Studio has no Perry of its own: when it runs from source, and in the Linux app.

### Workspace

- **Scene outliner**: entities, their parents, and UI layers.
- **Preview**: see below.
- **Inspector**: the fields of the scene, its entities and UI layers, and the UI theme. It offers the components, behaviors and prefabs of your project: found in the source text at first, and reported by the game once its preview has started. Names built at run time are not found in the source text. Prefab files are edited as text.
- **World State tab**: the resources and tables of the running game's `app.store`, with the first five rows of each table. State that a game keeps anywhere else does not appear.

There are two kinds of preview:

- **Script Runtime** bundles the project's `entryScript`, including unsaved edits, and runs it in an iframe. This is what opens first. The script must `export default defineGame({ ... })`; the page creates the canvas and the HAL, and Pause and Step control the game's loop.
- **Dialogue preview** runs the project's `.pbtalk` script with `DialogueRunner`. It shows text only: backgrounds, characters and sounds appear as names, and calls to your TypeScript procedures do nothing. The `Game` / `Dialogue` switch at the lower left of the preview goes between the two. Playing from a line of the script opens the dialogue.

The Script Runtime opens the project's `entryScene`, with unsaved edits, when that is a `.scene.yaml` file. The Dialogue preview does not.

Edits of that scene and of `content/main/ui/theme.yaml` reach the running game at once. The game keeps what it has changed since it started, and code and other files need a restart of the preview. While the game runs, the Inspector shows the values in its world instead of those in the file.

The editors complete `periberri.yaml`, scenes, prefabs and the theme, and underline values of the wrong type and links to prefabs, parents, files and components that do not exist. Names of components are checked once the preview has started, because only the running game knows those of the engine. The scene that is open in the Scene tab cannot be opened as text.

The theme panel lists only the values that the GUI on the screen has asked for. A value that names a file, such as the image of a frame, is chosen from the project's assets of the formats the engine reads. In the desktop app, a file from elsewhere on the disk can be imported there too. Pick UI chooses an element with a click in the preview, and the Inspector then edits its look under `elements` of `content/main/ui/theme.yaml`. An element without an `id` in the code can only be opened in the script editor.

Pause also silences the game. A paused game that draws a 3D scene can be looked at from above with Overview: drag to move, right-drag or Shift-drag to turn, scroll to zoom, and WASD or the arrow keys to glide.

The `+` on the UI row of the Scene outliner makes a UI layer, kept in a `.ui.tsx` file, or lists one that the project has. Its parts are rows under the layer: `+` adds a text, a button, an image and so on, a drag or `Alt` with an arrow moves a part, and the Inspector edits it. A value can be fixed, read from a resource or an expression, and a button calls a procedure. Studio writes the imports and hooks that a value needs, and changes only the places it is about. Each edit shows in the running game at once, also one that is typed into the code, and can be undone. The states in the layer start anew.

The tree has every element that the file writes, and `×3` or `×0` where the running game has made another number than one, as loops and conditions do. Those that the code of a component makes are rows too, and lead to the code. What a loop or a condition makes can be edited, but only the code can move or delete it. Pick UI selects a part with a click in the preview. Exported components are in the menu of `+`, found in the source text, with fields for their props. Parts go into one that takes `children`. The preview starts again when a layer first imports a module.

A game shows these layers when it draws its UI with `GameUi` or `SceneUi` of `@periberri/gui`. The templates do.

The entity under the mouse in the Scene outliner is outlined in the preview. When it is outside the picture, its name appears at the edge with an arrow towards it. Pick entity selects entities with a click in the preview, and so does a click in Overview. A part of a prefab selects the instance it belongs to, and another click at the same place selects what is behind.

In a 3D scene, an entity counts as a box of the size of its scale. In a 2D game, an entity is where the sprites are that name it in `entity` of `SpriteBatchPass.push`. A game that draws its scene in another way shows no outlines.

Tabs keep their state while another one is shown. The game stands still while it is hidden.

The Script Runtime and the native preview run the pipeline and pack the assets first, into `.periberri/`, so the game reads current files with `hal.storage.readPak('boot.pak')`. `dist/` stays as the last build left it.

The native preview button compiles the game and the engine with `perry compile` and starts the result in its own window, drawn through `wgpu`. It works only in the desktop app, and on Linux only in one run from source, where it has not been tried yet.

F12 opens the devtools over a game started this way, in the theme of the Studio.

- **Frame** shows the frames per second, how long the newest frames took, and which parts of them took the longest. A click on a frame in the graph compares it with the others.
- **Log** lists the output of the game, or only its errors. ⌘C or Ctrl+C copies the selected line.
- **World** shows the tables and resources of `app.store`. The star beside a field keeps its value in view in the other tabs. A click on it there takes it away again.
- **Record trace** records when each part of a frame ran, as `pkgs/core/README.md` describes.

Native builds start from the same `entryScript` as the preview. A project that imports `@periberri/hal/web` is refused before compiling.

### Files

The lists of files show everything in the project folder. Files that are not text, such as pictures and sounds, do not open.
In the desktop app, files and folders dropped on a list are copied into the folder they were dropped on.
The Studio asks before it replaces a file. It does not replace `periberri.yaml`, the open scene or a file with unsaved edits.

### Changes made outside the Studio

The Studio watches the folder of the open project, so another editor, git or an agent can change its files meanwhile.
Files without unsaved edits are read again at once, and the preview starts again with them.
For a file with unsaved edits, the Studio asks whether to load the version on disk or to keep yours. Until you choose, it does not save that file.
A scene that cannot be read, as while it is half-written, leaves the last one open. So does `periberri.yaml` with its settings.
What the pipeline writes, listed under `outputs` in `periberri.yaml`, shows up in the editor but does not start the preview again.

With `pnpm studio:dev`, this works for the examples. Projects that the browser keeps in its own storage are not watched.

### Script editor

Monaco with `.pbtalk` highlighting, diagnostics, completion, hover and go-to-definition.
It can assign line IDs, export translations to CSV, and check a translated CSV before importing it.
Completion covers what is in the `.pbtalk` files, and the tags that the code declares with `defineTextTag`. A `[~name]` that no code declares is an error. Completion does not know the project's actors, assets or TypeScript procedures.

### Tests

Run Tests in the Build menu saves the project and runs its `*.test.ts` and `*.test.tsx` files with Vitest. The output goes to the Console. It works in the desktop app only.

The file lists of the Script editor and of the Workspace mark each test file as passed, failed, running or not run yet. A folder shows the worst of the tests in it. The button that appears on a row runs only that file or folder, and a click on a failed mark shows the output. Editing a test file takes its mark back to not run. Editing the code it tests does not.

```ts
import { expect, test } from 'vitest';
import { WorldStore } from '@periberri/core';

test('a new world is empty', () => {
  expect(new WorldStore().entityCount).toBe(0);
});
```

The Studio carries Vitest, so the project needs no `node_modules/`. A `vitest.config.ts` in the project is not read. The tests run in Node.js, without a window or a GPU. [`@periberri/testing`](../testing) starts the game of the project there, presses its keys, and clicks what is on its screen.

### Assets and Build

Pack Assets runs the project's pipeline and packs its `.pbtalk` files, `.ftl` files and assets into `.pak` files.
It runs the same script as a build from the command line, in the desktop app only.
The sizes shown in Assets count dialogue and locale data only.

The build step compiles the game with `perry compile`, the same way as the native preview. On macOS it produces a signed `.app`, on Windows an `.exe`, and on Linux an executable. It builds only for the system it runs on, and on a Mac also for iOS.

For iOS it produces an unsigned `.app` for devices. Sign it with your own certificate before you install it. This needs Xcode and Rust, and a Studio run from source, because the installed app carries no libraries for iOS. For the simulator, build from the command line with `--target ios-simulator`.

The other targets can be selected, but building them stops with an error. For the web, run the project's own web build script.

The `.pak` files go inside the executable or into the app folder. On Windows they always go next to the `.exe`, because Perry needs a clang to embed them there. On iOS they always go into the `.app`, because Perry embeds nothing for it. Nothing loads them for you; the game has to read them.

The Steamworks switch does not add the SDK to the build.

### Build on Linux

Games for x86_64 and arm64 are set up, each built on a machine of its own kind. 04 and 05 have run on Debian 13 for arm64, under X11 with a software Vulkan driver. x86_64, Wayland and sound have not been tried. The names below are those of Debian and Ubuntu.

- To build, install `clang` 15 or later, `libclang-dev`, `build-essential`, `pkg-config`, `git` and `libasound2-dev`, and also Rust with `rustfmt` and the Perry CLI. Run the Studio from source. The installed one cannot build games on Linux, because it carries neither Perry nor the compiled crates.
- To play, a machine needs a Vulkan driver such as `mesa-vulkan-drivers`, with `libvulkan1`, `libasound2`, `fontconfig` and `libstdc++6`. Ubuntu 24.04 calls ALSA `libasound2t64`. Text is drawn with the fonts of the system, so it needs some, such as `fonts-noto-cjk` for Japanese.
- Under X11 the game opens `libx11-6`, `libx11-xcb1`, `libxcb1`, `libxcursor1`, `libxi6`, `libxkbcommon0` and `libxkbcommon-x11-0`. Under Wayland it opens `libwayland-client0` and `libxkbcommon0`.

A game needs a glibc at least as new as the one of the machine that built it.

### Build from the command line and in CI

The Studio builds a game without opening a window:

```bash
"/Applications/PeriBerri Studio.app/Contents/MacOS/periberri-studio" build path/to/game --mode release
```

It runs the pipeline, packs the assets, compiles the game and puts it into `dist/<platform>/`. It exits with an error when any of these fails.

- `--mode release` is the default. `--mode dev` leaves the `.pak` files unencrypted, takes VRM models that forbid redistribution, and keeps debug symbols.
- `--target` builds for one platform. Without it, the command builds the platforms that `targets` enables and this system can build.

Everything else comes from `periberri.yaml`, the same as in the Release tab:

```yaml
name: My Game
version: 1.0.0
bundle:
  identifier: com.example.my-game
  icon: content/main/assets/images/icon.png
  macosSignIdentity: "-"
targets:
  macos: true
  windows: true
packaging:
  nativeMode: embedded
encryption:
  enabled: true
build:
  cacheDir: .periberri/cache
  perryDir: ~/perry/target/prod
```

The encryption key comes from the `PERIBERRI_PAK_KEY` environment variable.

`build.cacheDir` keeps the compiled objects and the outputs of the pipeline for the next build. `.periberri/cache` is the default. The folder must be in `.periberri/` or outside the project. Save it in CI and restore it before the next build. Compiled objects are found again only when the project is at the same path as before, which is so on GitHub Actions. Old ones are not removed, so change the key of the cache when it gets large.

`build.perryDir` names the folder of another Perry compiler, from the project folder or from `~/`. Without it, Run Native and builds use the one of the Studio. It can also be set in the project settings.

A job for GitHub Actions, once the Studio is in `/Applications` on the runner:

```yaml
- uses: actions/checkout@v7
- uses: actions/cache@v6
  with:
    path: .periberri/cache
    key: periberri-${{ runner.os }}-${{ github.sha }}
    restore-keys: periberri-${{ runner.os }}-
- run: |
    "/Applications/PeriBerri Studio.app/Contents/MacOS/periberri-studio" build . --mode release
  env:
    PERIBERRI_PAK_KEY: ${{ secrets.PERIBERRI_PAK_KEY }}
```

On Windows the Studio is a windowed program, which PowerShell does not wait for. Start it with `Start-Process -Wait -PassThru` and check `ExitCode`.

## Names in a project

`ProjectIndex` of `@periberri/builder` reads what the files of the open project define: component tables, behaviors, prefabs, procedures, UI layers and scenes, with their places. Builds write the same into `.periberri/metadata.json`. `src/feats/symbol-indexing/` gives it the texts that are being edited, and joins it with what the running game reports. It reads only the files whose text changed. The Inspector, the completion and checks of YAML files, and going to a definition all use it. Names in dialogue scripts are searched as text, since only the code of the game knows what they stand for.

## Languages

The screens are in English and Japanese. The Studio starts in the language of the system, and the settings change it. They are in the menu of the PeriBerri icon, together with the light and dark theme.
The texts are in `src/locales/en.ts` and `src/locales/ja.ts`. Components read them with `useTranslation()`, and other code with `translateStatic()`.
The Console, the messages of the build tools, and the problems found in `.pbtalk` files are in English only.

## Known gaps

- UI parts cannot be moved or resized with the mouse in the preview, only in the Scene outliner and the Inspector.
- There is no autosave or crash recovery. Files are written when you save or build.
- Only one `.scene.yaml` per project opens in the visual editor. Others open as text.
- `periberri.yaml` is copied into the built app, including the encryption key written in it.
- In a plain browser you can open the examples and edit them, but nothing is written to disk.
- Native builds need Apple's Command Line Tools on a Mac, and Visual Studio or its Build Tools with the C++ workload on Windows. Their licences do not allow shipping them with the Studio. On Windows the start screen and the build screen link to the download and the licence when they are missing.
- Games for iOS have been run in the simulator only, not on a device.
- The Windows app has not been used on Windows yet. Games built for Windows have been run in Wine.
- On Linux the Studio has only been started, on Ubuntu 22.04. The web view had no WebGPU there, so games that draw through `hal.gpu` get no preview. The installed app builds no native games there, and the window of a Studio run from source has not been tried.

## Installers

`pnpm studio:tauri:build` makes an app that needs none of this repository, Node.js, Perry and Rust.
`scripts/packEngine.mjs` first packs the Studio's scripts, the engine packages, `examples/`, the npm packages the scripts load and the Node.js that runs the build into `engine.tar.gz`, and the app carries that archive. On macOS and Windows it also packs the Perry compiler with the library behind `WebSocket`, and `periberri-wgpu` and `periberri-gui` already compiled.

`THIRD_PARTY_LICENSES.txt` in the app holds the licences of the Rust code in it, and a build from the Release tab puts a copy into each game. `licenses/perry-<version>.txt` is Perry's part of it, and `licenses/ircam-listen-hrtf.txt` is for the measurements that native games place sounds by. When you change the version of Perry, make a new one as `scripts/collectCrateNotices.mjs` says.

On first use the app unpacks it into the user's data directory, on macOS `~/Library/Application Support/dev.periberri.studio/engines/`, on Windows `%LOCALAPPDATA%\dev.periberri.studio\engines\`. Opening another build of the Studio replaces the unpacked engine.
Projects go into `~/PeriBerriProjects`, and the examples are copied to `~/PeriBerriProjects/examples`. An example that is already there is left alone, so delete its folder to get the one of a newer Studio.

A Studio started from the repository with `pnpm studio:tauri` uses the repository, and the `node`, `perry` and Rust on the machine.

`.github/workflows/studio.yml`, which you start by hand on GitHub, builds the installers for macOS, Linux and Windows, and compiles `04-mini-arena` with the macOS and Windows ones.

## Commands

```bash
# Desktop app, from the repository root
pnpm studio:tauri

# Desktop app bundle
pnpm studio:tauri:build

# Frontend only, on port 1420
pnpm studio:dev

# Tests
./node_modules/.bin/vitest run pkgs/app
cargo test --manifest-path pkgs/app/src-tauri/Cargo.toml
```

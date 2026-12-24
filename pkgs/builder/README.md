# `@periberri/builder`

Build-time tools: pack scripts, text and assets into `.pak` files, move translations through `.ftl` and CSV, check VRM licenses, and generate typed TypeScript.

## Features

- **Project Fluent (`.ftl`) & Binary `PLLT` Locale Tables** (`ftl.ts`): Parses and writes a subset of Fluent: comments, multiline text and `{ $var }` placeables. Plurals and selectors are not supported, and nothing substitutes `{ $var }` at run time. It also packs `PLLT` lookup tables keyed by `StringId (uint32)` for `lang-<locale>.pak`.
- **Scenario Translation CSV Pipeline** (`csvL10n.ts`):
  - Exports RFC 4180 CSV (optional UTF-8 BOM `\uFEFF`) with columns `id,file,scene,speaker,context,source,target,status,voice_file,cues`.
  - Supports `mode: 'all' | 'diff'` (`new` / `changed` detection via source FNV-1a hash).
  - Safe validated import preserves existing translations and flags missing/extra `[!cue]` tags, `{ $var }` placeable mismatches, unclosed inline markup tags, and max-length warnings.
- **VRM 0.x & 1.0 License Verification** (`vrmCheck.ts`): Reads the license fields in a VRM file. In release builds a model that forbids redistribution is left out of the pack, and `buildProject` returns `ok: false`. Commercial use is checked only when `vrmPolicy.requireCommercial` is set.
- **Code Generation & Project Building** (`codegen.ts`, `builder.ts`):
  - Builds `.pbtalk` scripts, `.ftl` locales, and asset buffers into `boot.pak` and `lang-<locale>.pak`. Asset bytes are packed as they are: images, models, fonts and audio are not converted. The packs are encrypted only when `encryptionKey` is set.
  - Emits typed `assets.gen.ts` (`Assets`, `Scenes`, `LineIds`, `Procs`) and bootstrap source for PerryTS. PeriBerri Studio writes that bootstrap but does not compile it; it builds from its own generated entry.

## Build a project folder

```bash
node pkgs/builder/scripts/buildProject.mjs examples/05-urban-deathmatch
```

Node loads the TypeScript sources directly, so this needs a Node version that strips types by default (22.18 or later).

It reads, from the project folder:

- `periberri.yaml`
- every `.pbtalk` file, except under `sandbox/`, `node_modules/`, `dist/`, `target/` and folders whose name starts with a dot
- `content/<group>/locales/<locale>.ftl`, or the `.ftl` files in `content/<group>/locales/<locale>/`, for each locale in `periberri.yaml`
- every file under `content/<group>/assets/`, without files whose name starts with a dot

It writes `dist/boot.pak`, `dist/lang-<locale>.pak`, `.periberri/assets.gen.ts`, `.periberri/bootstrap.gen.ts`, `.periberri/dialogueScenes.gen.d.ts` and `.periberri/metadata.json`. When there is an error it writes no pack and exits with code 1.

- **Asset names.** An asset is looked up by its path from the project, such as `content/main/assets/audio/ban.wav`.
- **No conversion.** Every asset is packed byte for byte. Audio stays in the format it was in, and the game has to decode it, with `decodeWav()` of `@periberri/audio` or `hal.audio.decode()`.
- **Kinds.** `.wav`, `.ogg`, `.m4a`, `.mp3` and `.flac` are marked `Audio` and `.vrm` is marked `VrmMeta`. Everything else is marked `Raw`.
- **Only what changed.** Packs that would come out the same are left as they are, and `output` of the result is then `null`. Encrypted packs are made anew every time. What was read from each source file is kept in `build.cacheDir`, so a build or a preview parses only the files whose content is another one now. It is safe to delete that folder.
- **Metadata.** `metadata.json` tells tools what the project defines, with the file, the line and the column: component tables, behaviors, prefabs, procedures, text tags, GUI components, scenes, the `app.openScene` calls and the `@scene` of dialogue scripts. It is read from the sources with their parsers, without running the game. A name that is put together while the game runs is not in it. `ProjectIndex` in `src/projectIndex.ts` gives the same for texts in memory, and Studio uses it for its jumps and completions.
- **Names of dialogue scenes.** `dialogueScenes.gen.d.ts` tells `@periberri/dialogue` the `@scene`s of the project. `startScene('intor')` is then a type error. Studio does the same while you edit. For `tsc`, add `.periberri/*.d.ts` to `include` of your `tsconfig.json`, since patterns such as `**/*` leave out folders that start with a dot.
- **UI layers** that scenes list are imported by the start code of the game. A procedure or a text that a `.ui.tsx` file names and the project does not seem to have is a warning, because a game can make some while it runs.
- **Scenes and prefabs** are not packed. The bundler puts them into the game's code. A missing `entryScene` is a warning, and so is a value of the wrong type in it.

### Folders

`src/projectLayout.ts` defines the folders of a project and checks them on every build. Whatever would be missing from the game is an error: assets, translations and themes in a folder that is not read, formats that are not read, paths under `content/` that lead nowhere or into another group than `main`, the same translation key in two files, and imports from `sandbox/`. Other files in the wrong place are warnings.

### Encryption key

When `encryption.enabled` is `true` in `periberri.yaml`, pass the key in the `PERIBERRI_PAK_KEY` environment variable. Without it the build stops. `encryption.keyHex` in `periberri.yaml` is ignored with a warning, because that file is committed and is copied into the built app.

The game needs the same key to read the packs, so it has to ship with the game. Encryption deters casual copying and nothing more.

## Pipeline

A project can make its assets with scripts of its own. The steps go in `periberri.yaml`:

```yaml
pipeline:
  sfx:
    run: tools/sfx/render.ts
    inputs:
      - tools/sfx/**/*.ts
    outputs: [content/main/assets/audio/sfx]
  atlas:
    run: tools/atlas.ts
    inputs: [art/*.png]
    outputs: [content/main/assets/images/atlas.png]
    dependsOn: [sfx]
```

Building the project folder runs the steps first, so what they write is packed.

- `run` is a module that Node can load. Its default export is called with `{ projectDir, inputs, outputs }`, all absolute paths. `PipelineStepModule` is its type.
- `inputs` are glob patterns. The module named in `run` counts as an input without being listed; modules it imports do not.
- `outputs` are the files and folders the step writes. The step deletes its own stale files.
- `dependsOn` names steps that have to run before this one.

A step runs again when its fields, its inputs or its outputs changed. `periberri.lock.yaml` keeps what each step last read and wrote. Commit it when the outputs are committed, so that a fresh checkout does not make them again. Steps run one at a time, each in its own process.

The outputs are also kept in the folder that `build.cacheDir` names, by default `.periberri/cache/`. A checkout without them gets them from there when the step and its inputs are the same, so CI only has to save that folder. List every file a step reads in `inputs`, or it gets old outputs.

## API

`readProjectScenes(projectDir, entryScene)` of `@periberri/builder/projectScenes` reads the scenes and prefabs of a project. A test gets them through [`@periberri/testing`](../testing). It uses `node:fs`, so a game cannot import it.

The folder entry lives in `src/buildProjectDir.ts`. It uses `node:fs`, so `src/index.ts` does not export it. `buildProject` takes everything from memory and runs in the browser.

```ts
import { AssetKind } from '@periberri/asset';
import { buildProject, exportTranslationCsv, importTranslationCsv } from '@periberri/builder';

const built = buildProject({
  manifest: {
    name: 'my-novel',
    defaultLocale: 'ja',
    locales: ['ja', 'en'],
    entryScene: 'content/main/scenes/title.scene.yaml',
    entryScript: './src/main.ts',
    release: true,
    encryptionKey: process.env.PERIBERRI_PAK_KEY,
  },
  pbtalkFiles: [{ path: 'content/main/scenarios/ch01.pbtalk', source: pbtalkSource }],
  localeFiles: [{ path: 'content/main/locales/en.ftl', locale: 'en', source: enFtlSource }],
  assets: [{ logicalPath: 'content/main/assets/images/classroom.tex', kind: AssetKind.Texture, data: texBytes }],
});

// Export only new or changed lines, then check the translated CSV
const exported = exportTranslationCsv(built.extractedLines, {
  mode: 'diff',
  existingTarget: existingEnMap,
});
const imported = importTranslationCsv(translatedCsv, {
  sourceLines: built.extractedLines,
  existingTarget: existingEnMap,
  maxLength: 120,
});
```

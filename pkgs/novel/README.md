# `@periberri/novel`

Visual novel parts built on `@periberri/core`, `@periberri/net`, `@periberri/dialogue`, and `@periberri/gui`.

The same `.pbtalk` script can be shown as a full-screen dialogue window, as a small comms overlay during gameplay, or as an overhead bubble. The overhead bubble has a fixed position and does not follow an actor.

## Architecture

- **World Store Schemas (`schemas.ts`)**:
  - `'session'` lifetime: `DialogueConfig` (`mode: 'adv' | 'nvl'`, `presentation: 'novel_window' | 'comms_hud' | 'overhead'`, `autoMode`, `skipMode`, `textSpeed`, `currentChapterTitle`; the runner does not read `textSpeed`), `SpeechChannelTable` (multi-channel utterances & NVL paragraph buffer), `NovelStageTable` (backgrounds, actors, BGM/BGS, transitions), and `BacklogTable`.
  - `'profile'` lifetime: `NovelProfileResource` (read bitset and audio volumes; nothing applies the volumes yet), `ReadLinesTable` (exact read line hashes), and `CgGalleryTable` (expression-diff grouping under a single gallery slot).
- **Utterance-Head Snapshot Ring Buffer (`checkpoints.ts`)**:
  - Captures `store.saveLifetime('session')` + `runner.serialize()` into a fixed-capacity ring buffer (default 64 lines) at every utterance head.
  - **Clean Checkpoint Save (`saveCleanSlot` / `loadCleanSlot`)**: returns a save record taken at the start of the current line, even if a transition is running. It holds `'session'` state only, and the thumbnail is empty unless you supply one. Storing the record is up to the caller.
  - **Backlog Jump (`jumpToBacklogEntry`)**: restores `WorldStore` session state and `DialogueRunner` to a line that is still in the buffer.
- **Languages (`controller.ts`)**:
  - `NovelController.reloadTexts()` writes the shown lines, the choices, the backlog and the chapter title into the store again after the language changed. Call it after `loadCleanSlot` and `jumpToBacklogEntry` too, since they bring back the texts of the language they were captured in.
- **Scene Replay Sandbox (`replay.ts`)**:
  - `startSceneReplay()` forks the base store via `baseStore.fork({ profileMode: 'clone' })` so a replay does not change the main playthrough.
- **Action Maps & Composable Views (`actionMaps.ts`, `controller.ts`, `views.tsx`)**:
  - `createNovelModalActionMap()` vs. `createCommsOverlayActionMap()` (which leaves `MouseLeft` and movement keys free for FPS combat).
  - `@periberri/gui` TSX views: `NovelWindowView` (ADV & NVL), `CommsWipeHudView`, `DialoguePresenterView`, `ChoiceOverlayView`, `BacklogModalView` (with Voice Replay & Jump Here buttons), and `SaveLoadScreenView`.
- **Data-Driven Skinning (`skin.ts`)**:
  - `NovelSkin`, which the `novel` section of the project's `content/main/ui/theme.yaml` overrides, built-in presets (`'midnight-slate'`, `'literary-ivory'`, `'classic-9slice'`, `'tactical-comms'`), `parseNovelSkinJson()` / `serializeNovelSkinJson()`, `WorldStore`-backed `NovelSkinResource` (`lifetime: 'profile'`), `setNovelSkin()` / `applyNovelSkinPreset()` / `getNovelSkin()`, and `useNovelSkin(override)`.
  - Views read `useNovelSkin(props.skin)`. `NovelWindowView` and the choice buttons switch to `<NineSlice>` when `frameTexture` is set, to the path of a PNG among the assets or to a name registered with `registerTexture`; the other views do not.
  - Ruby and emphasis marks are parsed, but these views do not draw them.
  - The letters inside the text tags of the game, such as `[~wave]...[/~wave]`, move in the line that is said now. Give the `GuiRoot` the declarations with `textTags: app.textTags`. The paragraphs before it in NVL mode, the backlog and the choices stand still.
  - Lines are broken for the whole text from the start, and the comms subtitle and the overhead bubble have their full size while the line is typed.

## Usage

```tsx
import { WorldStore } from '@periberri/core';
import { DialogueRunner, compilePbtalk } from '@periberri/dialogue';
import { GuiRoot } from '@periberri/gui';
import {
  DialoguePresenterView,
  NovelController,
  extractNovelMetadata,
} from '@periberri/novel';

const compiled = compilePbtalk(`
@scene ch01, title="Chapter 1"
alice: "Welcome to PeriBerri!" #id:ch01_001
`);

const store = new WorldStore();
const runner = new DialogueRunner({
  pbc: compiled.bytecode,
  fallbackStrings: compiled.stringTable,
});
const novel = new NovelController({
  store,
  runner,
  ...extractNovelMetadata(compiled),
});

novel.startScene('ch01');
novel.step(1 / 60);

const gui = new GuiRoot({ store, viewportWidth: 1280, viewportHeight: 720 });
gui.mount(<DialoguePresenterView onAdvance={() => novel.advance()} />);
const commands = gui.render(1 / 60);
```

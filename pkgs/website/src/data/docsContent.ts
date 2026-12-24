import type { CodeLanguage } from '../lib/tokenizer.ts';

export type DocPart = 'guide' | 'internals';

export type DocBlock =
  | { readonly type: 'heading'; readonly level: 2 | 3; readonly id: string; readonly text: string }
  | { readonly type: 'paragraph'; readonly text: string }
  | { readonly type: 'code'; readonly language: CodeLanguage; readonly filename?: string; readonly code: string }
  | { readonly type: 'table'; readonly headers: readonly string[]; readonly rows: readonly (readonly string[])[] }
  | { readonly type: 'callout'; readonly tone: 'note' | 'tip' | 'caution'; readonly title: string; readonly text: string }
  | { readonly type: 'list'; readonly items: readonly { readonly lead?: string; readonly text: string }[] };

export interface DocChapter {
  readonly slug: string;
  readonly part: DocPart;
  readonly group: string;
  readonly order: number;
  readonly title: string;
  readonly shortTitle: string;
  readonly summary: string;
  readonly blocks: readonly DocBlock[];
}

export interface DocSearchResult {
  readonly slug: string;
  readonly title: string;
  readonly group: string;
  readonly part: DocPart;
  readonly matchedSnippet: string;
}

export const DOC_CHAPTERS: readonly DocChapter[] = [
  // =========================================================================
  // PART 1 — USER GUIDE
  // =========================================================================

  // 1. getting-started
  {
    slug: 'getting-started',
    part: 'guide',
    group: 'Getting Started',
    order: 1,
    title: 'Introduction & Quickstart',
    shortTitle: 'Introduction & Quickstart',
    summary:
      'Set up the PeriBerri workspace, launch PeriBerri Studio, understand project folder layout, and configure periberri.yaml.',
    blocks: [
      { type: 'heading', level: 2, id: 'what-is-periberri', text: 'What is PeriBerri?' },
      {
        type: 'paragraph',
        text: 'PeriBerri is a TypeScript game engine and desktop studio for building 2D, 3D, and story-driven games. You write gameplay in TypeScript, build interfaces with TSX or visual skins, and write conversations in plain-text .pbtalk files.',
      },
      {
        type: 'paragraph',
        text: 'Games run in the browser, drawn with WebGPU. For native builds, Perry compiles the same TypeScript ahead of time and the game draws with wgpu.',
      },
      {
        type: 'paragraph',
        text: 'Native builds are made for macOS, Windows, Linux and iOS. Windows builds have so far been run only in Wine, and iOS builds only in the simulator. Linux builds have been run on Debian 13 for arm64, under X11 with a software Vulkan driver. See Exporting & Platform Support for the details.',
      },
      { type: 'heading', level: 2, id: 'launch-studio', text: 'Install dependencies and launch PeriBerri Studio' },
      {
        type: 'paragraph',
        text: 'From the workspace root, install packages with pnpm and start PeriBerri Studio. You need Node.js 22.18 or later. Studio is a desktop app, so you also need Rust. Building a game needs the Perry compiler as well.',
      },
      {
        type: 'code',
        language: 'bash',
        filename: 'Terminal',
        code: `$ pnpm install
$ pnpm studio:tauri

# Type check and test
$ pnpm typecheck
$ pnpm test
$ pnpm test:rust`,
      },
      { type: 'heading', level: 2, id: 'project-layout', text: 'Project folder layout' },
      {
        type: 'paragraph',
        text: 'Scripts, scenes, dialogue and translations are plain text, so they work with Git and any editor.',
      },
      {
        type: 'code',
        language: 'text',
        filename: 'my-game/',
        code: `my-game/
├── periberri.yaml        # App metadata, entryScript, locales, and packaging options
├── content/
│   └── main/           # Add a folder beside it for each chapter or DLC
│       ├── scenes/     # .scene.yaml files
│       ├── prefabs/    # .prefab.yaml files
│       ├── scenarios/  # Plain-text .pbtalk dialogue scripts
│       ├── locales/    # Translations, one .ftl file or folder per language
│       ├── ui/         # UI layers (.ui.tsx) and the theme (theme.yaml)
│       └── assets/     # images/, models/, audio/ and fonts/
├── src/                # TypeScript gameplay code and TSX UI, by topic
├── tools/              # Scripts that make assets. Not part of the game
├── sandbox/            # Experiments. Previews and builds leave them out
└── dist/               # Packed .pak files and exported builds`,
      },
      {
        type: 'paragraph',
        text: 'Refer to an asset by its path from the project folder, such as content/main/assets/images/boat.png. A group may use its own files and those of main. The build reports files in the wrong place and paths that lead nowhere.',
      },
      { type: 'heading', level: 2, id: 'periberri-yaml', text: 'Configuring periberri.yaml' },
      {
        type: 'paragraph',
        text: 'entryScript is the file that starts your game. Its default export is a game made with defineGame() from @periberri/core. Studio, web builds and native builds prepare the canvas or window and the platform layer, then run that game. entryScene is the .scene.yaml file the game opens first, before onInit runs.',
      },
      {
        type: 'code',
        language: 'text',
        filename: 'periberri.yaml',
        code: `name: harbor-courtyard
defaultLocale: en
locales: [en, ja]
entryScript: src/main.ts
entryScene: content/main/scenes/title.scene.yaml`,
      },
      {
        type: 'paragraph',
        text: 'In PeriBerri Studio, editing a .pbtalk script restarts the preview from the beginning of the scene. Saving a TypeScript file rebuilds and reloads the game.',
      },
    ],
  },

  // 2. first-game
  {
    slug: 'first-game',
    part: 'guide',
    group: 'Getting Started',
    order: 2,
    title: 'Your First Game',
    shortTitle: 'Your First Game',
    summary:
      'Build a small game from an empty folder: a scene, two behaviors, drawing, and a test that plays it.',
    blocks: [
      { type: 'heading', level: 2, id: 'what-you-build', text: 'What you will build' },
      {
        type: 'paragraph',
        text: 'A blue circle that you move with WASD, and coins that give points when it touches them. The game has five short files and a test, and it runs in the browser and as a native app without changes.',
      },
      {
        type: 'paragraph',
        text: 'In PeriBerri Studio, create a project from the Blank template. Then replace or add the files below. You can also write them in any editor, and open the folder in Studio afterwards.',
      },
      { type: 'heading', level: 2, id: 'project-file', text: '1. Name the project' },
      {
        type: 'paragraph',
        text: 'periberri.yaml says which script starts the game and which scene opens first.',
      },
      {
        type: 'code',
        language: 'text',
        filename: 'periberri.yaml',
        code: `name: coin-field
version: 0.1.0
entryScript: src/main.ts
entryScene: content/main/scenes/field.scene.yaml
defaultLocale: en`,
      },
      { type: 'heading', level: 2, id: 'describe-scene', text: '2. Describe the scene' },
      {
        type: 'paragraph',
        text: 'A prefab is an entity you can place many times. This one is a coin worth one point.',
      },
      {
        type: 'code',
        language: 'text',
        filename: 'content/main/prefabs/coin.prefab.yaml',
        code: `name: coin
components:
  Look: { color: "#facc15", radius: 12 }
behaviors:
  Coin: { value: 1 }`,
      },
      {
        type: 'paragraph',
        text: 'The scene places the hero and two coins. The second coin changes the value it got from the prefab.',
      },
      {
        type: 'code',
        language: 'text',
        filename: 'content/main/scenes/field.scene.yaml',
        code: `id: field
entities:
  - name: hero
    transform: { x: 160, y: 200 }
    components:
      Look: { color: "#38bdf8", radius: 18 }
    behaviors:
      Hero: { speed: 240 }
  - name: coin_near
    prefab: coin
    transform: { x: 320, y: 200 }
  - name: coin_far
    prefab: coin
    transform: { x: 560, y: 320 }
    behaviors:
      Coin: { value: 5 }`,
      },
      { type: 'heading', level: 2, id: 'write-rules', text: '3. Write the rules' },
      {
        type: 'paragraph',
        text: 'Look, Hero and Coin are the names the scene uses. Look only holds data. Hero moves its entity on every tick. Coin holds a value and does nothing by itself.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/rules.ts',
        code: `import { defineBehavior, defineResource, defineTable, t } from '@periberri/core';

/** A circle on the screen. */
export const Look = defineTable('Look', {
  color: t.str('#ffffff'),
  radius: t.f32(16),
}, { lifetime: 'scene' });

/** Where the player wants to go, from -1 to 1 on each axis. */
export const Walk = defineResource('Walk', { x: t.f32(0), y: t.f32(0) });
export const Score = defineResource('Score', { points: t.i32(0) });

export const Hero = defineBehavior({
  name: 'Hero',
  lifetime: 'scene',
  state: { speed: t.range(0, 600, 240) },
  onEach(self, dt, { store }) {
    const { x, y } = store.resource(Walk).get();
    self.transform.x += x * self.speed * dt;
    self.transform.y += y * self.speed * dt;
  },
});

export const Coin = defineBehavior({
  name: 'Coin',
  lifetime: 'scene',
  state: { value: t.i32(1) },
});`,
      },
      { type: 'heading', level: 2, id: 'start-and-draw', text: '4. Start the game and draw it' },
      {
        type: 'paragraph',
        text: 'defineGame() connects the parts. tables and behaviors list what scenes may use. onFixedTick runs 60 times a second and changes the game. onRender runs once per frame and only draws.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/main.ts',
        code: `import { defineGame, Transform, type WorldStore } from '@periberri/core';
import { GpuCanvas } from '@periberri/gui';
import { Coin, Hero, Look, Score, Walk } from './rules.ts';

const REACH = 30;
let canvas: GpuCanvas | undefined;

function collectCoins(store: WorldStore) {
  const places = store.table(Transform);
  const heroes = store.table(Hero.stateTable);
  const coins = store.table(Coin.stateTable);
  const hero = places.get(heroes.entities[0]!)!;

  // Copy the list, because despawn() changes the table.
  for (const entity of [...coins.entities.slice(0, coins.count)]) {
    const coin = places.get(entity)!;
    if (Math.hypot(coin.x - hero.x, coin.y - hero.y) > REACH) continue;
    const score = store.resource(Score);
    score.set({ points: score.get().points + coins.get(entity)!.value });
    store.despawn(entity);
  }
}

export default defineGame({
  title: 'Coin Field',
  tables: [Look],
  behaviors: [Hero, Coin],
  onInit({ hal, actions }) {
    actions.push({
      id: 'field',
      priority: 0,
      bindings: [
        { action: 'MoveX', sources: [{ type: 'keyAxis', positive: 'KeyD', negative: 'KeyA' }] },
        { action: 'MoveY', sources: [{ type: 'keyAxis', positive: 'KeyS', negative: 'KeyW' }] },
      ],
    });
    if (hal) canvas = new GpuCanvas(hal);
  },
  onFixedTick({ store, actions }) {
    store.resource(Walk).set({ x: actions.axis('MoveX'), y: actions.axis('MoveY') });
    collectCoins(store);
  },
  onRender({ store }) {
    canvas?.draw((ctx, width, height) => {
      ctx.fillStyle = '#0f172a';
      ctx.fillRect(0, 0, width, height);

      const looks = store.table(Look);
      for (const entity of looks.entities.slice(0, looks.count)) {
        const { x, y } = store.table(Transform).get(entity)!;
        const { color, radius } = looks.get(entity)!;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.fillStyle = '#ffffff';
      ctx.font = '24px sans-serif';
      ctx.fillText(\`Points: \${store.resource(Score).get().points}\`, 24, 40);
    });
  },
});`,
      },
      {
        type: 'paragraph',
        text: 'The preview in Studio now shows the game. Click it once so that it receives the keys. While it runs, the World State tab shows Score, Walk and the tables of the scene.',
      },
      { type: 'heading', level: 2, id: 'test-it', text: '5. Test it' },
      {
        type: 'paragraph',
        text: 'This test holds down the D key until the hero reaches the first coin. Run it with Build > Run Tests.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/main.test.ts',
        code: `import { expect, test } from 'vitest';
import { startGame } from '@periberri/testing';
import game from './main.ts';
import { Score } from './rules.ts';

test('the hero picks up the coin on the right', () => {
  const { store, input, waitUntil } = startGame(game, {
    projectDir: new URL('../', import.meta.url),
  });
  const readPoints = () => store.resource(Score).get().points;

  input.setKey('KeyD', true);
  waitUntil(() => readPoints() > 0, 2);
  expect(readPoints()).toBe(1);
});`,
      },
      { type: 'heading', level: 2, id: 'next-steps', text: 'Where to go next' },
      {
        type: 'list',
        items: [
          {
            lead: 'Another scene',
            text: 'Add a second .scene.yaml file and call app.openScene() with its id.',
          },
          {
            lead: 'A real interface',
            text: 'Replace the text on the canvas with a HUD in TSX. See In-Game UI & Skins.',
          },
          {
            lead: 'Sound',
            text: 'Play an effect when a coin disappears. See Audio & Voice.',
          },
          {
            lead: 'An app',
            text: 'Build it in the Release tab. See Exporting & Platform Support.',
          },
        ],
      },
    ],
  },

  // 3. studio
  {
    slug: 'studio',
    part: 'guide',
    group: 'Getting Started',
    order: 3,
    title: 'Using PeriBerri Studio',
    shortTitle: 'Using PeriBerri Studio',
    summary:
      'Find your way around the editor: the preview, the Inspector, the World State tab, and how Studio works next to other tools.',
    blocks: [
      { type: 'heading', level: 2, id: 'projects', text: 'Opening and creating projects' },
      {
        type: 'paragraph',
        text: 'The first screen opens a project folder, lists the examples, and creates a project from a template: Blank, Visual novel, 2D canvas or 3D scene. It also shows which build tools Studio found on your machine.',
      },
      { type: 'heading', level: 2, id: 'workspace', text: 'The workspace' },
      {
        type: 'table',
        headers: ['Part', 'What it does'],
        rows: [
          ['Scene outliner', 'Lists the entities of the scene, their parents, and its UI layers'],
          ['Preview', 'Runs your game, including edits you have not saved'],
          ['Inspector', 'Edits the selected entity, UI layer or theme. It offers the components, behaviors and prefabs of your project'],
          ['World State tab', 'Shows the resources and tables in app.store while the game runs'],
          ['Console', 'Shows the output of the game, of builds and of tests'],
        ],
      },
      {
        type: 'paragraph',
        text: 'Edits to the entry scene and to the UI theme reach the running game at once, and the game keeps what it has changed since it started. Changes to code restart the preview.',
      },
      { type: 'heading', level: 2, id: 'preview-tools', text: 'Looking into a running game' },
      {
        type: 'list',
        items: [
          {
            lead: 'Pause and Step',
            text: 'Pause stops the fixed ticks and the sound. Step moves on by one tick.',
          },
          {
            lead: 'Pick entity',
            text: 'Click something in the preview to select its entity.',
          },
          {
            lead: 'Pick UI',
            text: 'Click an element of the in-game UI to change its look in theme.yaml.',
          },
          {
            lead: 'Overview',
            text: 'Look at a paused 3D scene from above. Drag to move and scroll to zoom.',
          },
        ],
      },
      {
        type: 'paragraph',
        text: 'Outlines and picking work for 3D scenes, and for sprites that name their entity when they are drawn. A game that draws in another way shows none.',
      },
      { type: 'heading', level: 2, id: 'dialogue-preview', text: 'Previewing dialogue' },
      {
        type: 'paragraph',
        text: 'The Game / Dialogue switch at the lower left of the preview plays the .pbtalk script by itself. Backgrounds, characters and sounds appear as names there, and calls to your TypeScript procedures do nothing.',
      },
      { type: 'heading', level: 2, id: 'other-editors', text: 'Working with other editors' },
      {
        type: 'paragraph',
        text: 'Studio watches the project folder, so you can use another editor, Git or a coding agent at the same time. Files without unsaved edits are read again at once. If a file has unsaved edits, Studio asks which version to keep, and does not save it until you choose.',
      },
      { type: 'heading', level: 2, id: 'studio-in-browser', text: 'Trying it without Rust' },
      {
        type: 'paragraph',
        text: 'pnpm studio:dev runs Studio in a browser. You can open the examples and edit them, but nothing is written to disk. Native builds and tests need the desktop app.',
      },
    ],
  },

  // 4. scenes
  {
    slug: 'scenes',
    part: 'guide',
    group: 'Getting Started',
    order: 4,
    title: 'Scenes & Objects',
    shortTitle: 'Scenes & Objects',
    summary:
      'Organize your game into scenes with onEnter procedures and arrange entities in parent-child hierarchies.',
    blocks: [
      { type: 'heading', level: 2, id: 'scene-lifecycle', text: 'Scene lifecycle and onEnter' },
      {
        type: 'paragraph',
        text: 'A SceneDefinition lists the entities in a screen or stage, plus the procedure to run when it opens. The game opens entryScene by itself, and app.openScene(id) changes to another scene. mountScene() does the work: it creates the entities from their prefabs, links parents and children, and runs onEnter. It throws when the scene names something your game does not define. SceneUi of @periberri/gui draws the layers that ui lists. Rotations are in radians.',
      },
      {
        type: 'code',
        language: 'text',
        filename: 'content/main/scenes/courtyard.scene.yaml',
        code: `id: courtyard
ui: [Hud, DialogueBox]
onEnter:
  proc: courtyard.start
entities:
  - name: hero
    prefab: Player
    transform: { x: 2, y: 0, z: -1 }
  - name: lantern
    parent: hero
    transform: { x: 0.35, y: 1.15, z: 0.2 }`,
      },
      { type: 'heading', level: 2, id: 'entities-and-transforms', text: 'Placing objects and parent-child transforms' },
      {
        type: 'paragraph',
        text: 'Objects in a scene are entities with a Transform row (x, y, z, rx, ry, rz, sx, sy, sz). Call setParent() to attach one entity to another. A game made with defineGame() computes the world positions after every fixed tick. Call propagateTransforms() yourself if you need them earlier. The optional socket number is stored but does not affect the position yet.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/setupActors.ts',
        code: `import { propagateTransforms, setParent, Transform, type WorldStore } from '@periberri/core';

export function equipLantern(store: WorldStore) {
  const hero = store.spawn();
  const lantern = store.spawn();

  store.table(Transform).insert(hero, { x: 2, y: 0, z: -1 });
  store.table(Transform).insert(lantern, { x: 0.35, y: 1.15, z: 0.2 });

  // The lantern now moves with the hero
  setParent(store, lantern, hero);
  propagateTransforms(store);
}`,
      },
      { type: 'heading', level: 2, id: 'prefabs', text: 'Prefabs' },
      {
        type: 'paragraph',
        text: 'A prefab is an entity you can place many times, with its children. Put it in a .prefab.yaml file and name it in the prefab field of an entity.',
      },
      {
        type: 'code',
        language: 'text',
        filename: 'content/main/prefabs/villager.prefab.yaml',
        code: `name: villager
components:
  Reach: { radius: 1.3 }
behaviors:
  Talker: {}
children:
  - name: bubble
    transform: { y: 1.8 }`,
      },
      {
        type: 'paragraph',
        text: 'An entity in a scene can change single values of its prefab under transform, components and behaviors. The rest stays as in the prefab.',
      },
      { type: 'heading', level: 2, id: 'components-in-scenes', text: 'Using your own components in scenes' },
      {
        type: 'paragraph',
        text: 'Pass your tables to tables and your behaviors to behaviors of defineGame(). Scenes can then use them by name. A scene that names a missing component, or gives a field a value of the wrong type, does not open, and the error says which one.',
      },
      { type: 'heading', level: 2, id: 'drawn-by-the-scene', text: 'Describing a 3D scene in the file' },
      {
        type: 'paragraph',
        text: 'Give sceneTables3D of @periberri/render to defineGame(). Scene files can then hold a camera, lights, fog and simple shapes, and SceneView3D draws them.',
      },
      {
        type: 'code',
        language: 'text',
        filename: 'content/main/scenes/yard.scene.yaml',
        code: `id: yard
entities:
  - name: sky
    components:
      Environment3D: { background: "#d3e3f1", sunIntensity: 0.9 }
  - name: camera
    transform: { y: 2, z: 8 }
    components:
      Camera3DLens: { fov: 60 }
  - name: floor
    transform: { y: -0.1, sx: 20, sy: 0.2, sz: 20 }
    components:
      Mesh3D: { shape: box, color: "#64748b" }`,
      },
      {
        type: 'paragraph',
        text: 'Mesh3D draws a box, a sphere, a cylinder or a plane. It does not load model files.',
      },
      { type: 'heading', level: 2, id: 'leave-out', text: 'Leaving something out for a while' },
      {
        type: 'paragraph',
        text: 'Set enabled: false on an entity or a UI layer. It and everything under it is then left out of the game, and stays in the file.',
      },
    ],
  },

  // 5. input
  {
    slug: 'input',
    part: 'guide',
    group: 'Getting Started',
    order: 5,
    title: 'Input & Action Maps',
    shortTitle: 'Input & Action Maps',
    summary:
      'Bind keyboard, mouse, and gamepad controls to named actions, and decide which screen gets the input.',
    blocks: [
      { type: 'heading', level: 2, id: 'input-action-maps', text: 'Mapping controls with ActionMapStack' },
      {
        type: 'paragraph',
        text: 'Bind keys, mouse buttons and gamepad buttons to action names with ActionMapStack, and check the action in your gameplay code. For phones, place sticks and buttons on the screen with actions.touch.set(). They stand in for the keys you bound, and useTouchControls() from @periberri/gui gives you their state to draw. Pushing a higher-priority InputContext (such as a pause menu or dialogue screen) takes precedence over lower layers.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/input.ts',
        code: `import { ActionMapStack } from '@periberri/core';

export function registerControls(actions: ActionMapStack) {
  actions.push({
    id: 'gameplay',
    priority: 10,
    bindings: [
      { action: 'MoveX', sources: [{ type: 'keyAxis', positive: 'KeyD', negative: 'KeyA' }] },
      { action: 'Jump', sources: [{ type: 'key', code: 'Space' }, { type: 'gamepadButton', button: 0 }] },
      { action: 'Interact', sources: [{ type: 'key', code: 'KeyE' }] },
    ],
  });
}`,
      },
      { type: 'heading', level: 2, id: 'layered-input-contexts', text: 'Layering dialogue, HUD, and menu contexts' },
      {
        type: 'paragraph',
        text: 'Each InputContext can consume individual bound keys while letting others pass through, so a player can keep moving while advancing dialogue. Set consumeAll: true for a screen that should block everything below it, such as a pause menu.',
      },
      {
        type: 'table',
        headers: ['Layer', 'Active when', 'Example actions'],
        rows: [
          ['gameplay', 'Exploring or playing a level', 'MoveX, MoveY, Jump, Interact'],
          ['dialogue', 'A full-screen conversation is open', 'DialogueAdvance, AutoPlay, Backlog'],
          ['menu', 'Settings or save/load screen is open (consumeAll)', 'MenuUp, MenuDown, Confirm, Cancel'],
        ],
      },
      { type: 'heading', level: 2, id: 'reading-actions', text: 'Reading actions' },
      {
        type: 'table',
        headers: ['Method', 'Gives'],
        rows: [
          ['isDown(action)', 'Whether the action is held now'],
          ['justPressed(action)', 'Whether it was pressed in this frame'],
          ['justReleased(action)', 'Whether it was released in this frame'],
          ['axis(action)', 'A value from -1 to 1 for keyAxis and gamepadAxis, or the movement of the mouse for mouseAxis'],
        ],
      },
      {
        type: 'paragraph',
        text: 'Read justPressed() in onRender, which runs once per frame. A frame can have several fixed ticks or none, so onFixedTick may see a press twice or miss it.',
      },
      { type: 'heading', level: 2, id: 'raw-input', text: 'The mouse, fingers and browser keys' },
      {
        type: 'paragraph',
        text: 'app.hal.input gives the raw state, such as mouseX, mouseY and getTouches(). getFrameEvents() lists the presses of the frame in order. Browsers scroll or change focus on some keys. Name those keys in preventBrowserDefaults() to keep them for the game.',
      },
      {
        type: 'callout',
        tone: 'note',
        title: 'Gamepads and touch',
        text: 'Gamepads work in browsers only for now. Touches reach the game in browsers and on iOS.',
      },
    ],
  },

  // 6. scripting
  {
    slug: 'scripting',
    part: 'guide',
    group: 'Building Games',
    order: 6,
    title: 'Scripting Gameplay',
    shortTitle: 'Scripting Gameplay',
    summary:
      'Attach reusable gameplay behaviors with defineBehavior, declare the components it needs, and call your code from dialogue and UI.',
    blocks: [
      { type: 'heading', level: 2, id: 'writing-behaviors', text: 'Attaching behaviors with defineBehavior' },
      {
        type: 'paragraph',
        text: 'Use defineBehavior to describe how an entity updates each frame. List it under behaviors of defineGame(), and the game runs it on every fixed tick, in the order of the list. Attach it to an entity in a scene file, or with attach() in code. The Inspector in PeriBerri Studio offers your behaviors and their fields.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/patrolBeacon.ts',
        code: `import { defineBehavior, t } from '@periberri/core';

export const PatrolBeacon = defineBehavior({
  name: 'PatrolBeacon',
  lifetime: 'scene',
  state: {
    sweepAngle: t.f32(1.2),
    sweepSpeed: t.f32(0.8),
    active: t.bool(true),
  },
  scratch: {
    phase: t.f32(0),
    originYaw: t.f32(0),
  },
  onMount(self) {
    self.scratch.originYaw = self.transform.ry;
  },
  onEach(self, dt) {
    if (!self.active) return;
    self.scratch.phase += self.sweepSpeed * dt;
    self.transform.ry =
      self.scratch.originYaw + Math.sin(self.scratch.phase) * self.sweepAngle;
  },
});`,
      },
      { type: 'heading', level: 2, id: 'requiring-components', text: 'Declaring required components' },
      {
        type: 'paragraph',
        text: 'Every spatial entity exposes self.transform automatically. If a behavior depends on another table, such as Health, declare it under use. Pass autoAttachRequired: true to attach() to add missing ones. validateSceneConstraints() checks a whole scene.',
      },
      {
        type: 'list',
        items: [
          {
            lead: 'state',
            text: 'The behavior’s own data. Its lifetime setting decides whether it is saved.',
          },
          {
            lead: 'scratch',
            text: 'Temporary working values like timers or animation phase that reset when the scene unloads.',
          },
          {
            lead: 'use',
            text: 'Required sibling tables accessed directly on self with full TypeScript types.',
          },
        ],
      },
      { type: 'heading', level: 2, id: 'meeting-others', text: 'Reacting to other entities' },
      {
        type: 'paragraph',
        text: 'onInteract and onOverlap describe what happens when something uses or touches the entity. The engine does not look for contacts itself. Your code decides when they happen, and calls interact() or overlap() of the behavior.',
      },
      { type: 'heading', level: 2, id: 'procedures', text: 'Calling TypeScript from dialogue and UI' },
      {
        type: 'paragraph',
        text: 'When a dialogue choice or a button should change the game, such as unlocking a gate, write a procedure with defineProcedure.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/procedures.ts',
        code: `import { defineProcedure, defineResource, ProcedureRegistry, t } from '@periberri/core';

export const GateState = defineResource('GateState', {
  northUnlocked: t.bool(false),
});

export const openNorthGate = defineProcedure({
  name: 'gate.openNorth',
  run(ctx) {
    ctx.store.resource(GateState).set({ northUnlocked: true });
  },
});

export function registerProcedures(registry: ProcedureRegistry) {
  registry.register(openNorthGate);
}`,
      },
      {
        type: 'paragraph',
        text: 'In TSX, pass the procedure to the hook: useProcedure(openNorthGate). For .pbtalk scripts, add a handler under the same name to the hostProcs option of DialogueRunner; then @gate.openNorth() calls it. A call without a handler does nothing. For onEnter in a scene, list the procedure under procedures of defineGame().',
      },
    ],
  },

  // 7. dialogue
  {
    slug: 'dialogue',
    part: 'guide',
    group: 'Building Games',
    order: 7,
    title: 'Dialogue & Story (.pbtalk)',
    shortTitle: 'Dialogue & Story (.pbtalk)',
    summary:
      'Write branching conversations and staging in plain-text .pbtalk files, then add voices and translations.',
    blocks: [
      { type: 'heading', level: 2, id: 'screenplay-syntax', text: 'Writing scenes like a screenplay' },
      {
        type: 'paragraph',
        text: 'Dialogue lives in plain-text .pbtalk files under content/main/scenarios/. Blank lines separate click-to-advance beats, @ lines control staging, and > lines define interactive player choices.',
      },
      {
        type: 'code',
        language: 'pbtalk',
        filename: 'content/main/scenarios/harbor_intro.pbtalk',
        code: `@scene harbor_intro, title="Arrival at the Pier"
@bgm harbor_morning, volume=0.6

@transition rule="fade", duration=0.5
  @background harbor_pier
  @show maya, pose=stand, face=smile, at=center

maya(smile):
The ferry just cleared the breakwater. Ready to head inside? #id:p01_001

> Let's go right away. #id:p01_002
  @gate.openNorth()
  maya(cheer):
  Great — I'll unlock the north courtyard gate. #id:p01_003
> Give me a minute to look around. #id:p01_004
  maya(calm):
  Take your time. Meet me by the glass doors when you're ready. #id:p01_005`,
      },
      {
        type: 'paragraph',
        text: 'Start a scene from code with startScene() of DialogueRunner or NovelController. Studio underlines a name that no script has. To get the same from tsc, build the project once and add .periberri/*.d.ts to include in your tsconfig.json.',
      },
      { type: 'heading', level: 2, id: 'inline-cues', text: 'Timing and cues inside a line' },
      {
        type: 'paragraph',
        text: 'Tags inside a line can pause the text or trigger staging at an exact character. The staging itself goes in an indented block below the line, so translators see only the tag.',
      },
      {
        type: 'code',
        language: 'pbtalk',
        filename: 'content/main/scenarios/classroom_jp.pbtalk',
        code: `@scene classroom_talk, title="After School"

alice(shy) "???":
「……ねえ、[wait][!avert]昨日の[ruby=やつ]例の件[/ruby]、[em]本気[/em]なの？」 #id:c01_010
  !avert
    @face alice, look_away
    @se cloth_rustle, volume=0.6`,
      },
      {
        type: 'table',
        headers: ['Tag', 'Purpose'],
        rows: [
          ['[wait]', 'Pause text reveal mid-sentence until the player clicks or presses advance'],
          ['[!name]', 'Run the local !name cue block at the exact character position'],
          ['[em]...[/em]', 'Emphasis: italics in Latin scripts, dots in Japanese'],
          ['[ruby=reading]base[/ruby]', 'Furigana above the base text'],
          ['[tcy]12[/tcy]', 'Display short digits horizontally inside vertical text layouts'],
        ],
      },
      {
        type: 'paragraph',
        text: 'layoutText() in @periberri/render lays out emphasis, ruby and vertical digits. The ready-made dialogue views in @periberri/novel show plain text and ignore those three.',
      },
      { type: 'heading', level: 2, id: 'voice', text: 'Voice clips' },
      {
        type: 'paragraph',
        text: 'Each line has an #id: tag, and PeriBerri Studio can add missing ones. When a line with a speaker starts, NovelController calls your playVoice function with the name voices/<id>. Finding and playing the file is up to you. Use #voice:name to choose another name, or #voice:none for silence.',
      },
      { type: 'heading', level: 2, id: 'voice-and-localization', text: 'Translation' },
      {
        type: 'paragraph',
        text: 'Translated text is matched to lines by #id:, so you can edit or reorder the script without losing it.',
      },
      {
        type: 'list',
        items: [
          {
            lead: 'Fluent files',
            text: 'Translations live in one file per language, such as content/main/locales/en.ftl, or in a folder per language. Languages & Fonts shows how a game switches between them.',
          },
          {
            lead: 'CSV for translators',
            text: 'exportTranslationCsv() in @periberri/builder writes a spreadsheet. importTranslationCsv() reads it back and reports missing cues and broken tags.',
          },
        ],
      },
    ],
  },

  // 8. ui-and-skins
  {
    slug: 'ui-and-skins',
    part: 'guide',
    group: 'Building Games',
    order: 8,
    title: 'In-Game UI & Skins',
    shortTitle: 'In-Game UI & Skins',
    summary:
      'Restyle the UI with content/main/ui/theme.yaml, or build your own UI in TSX.',
    blocks: [
      { type: 'heading', level: 2, id: 'visual-skins', text: 'Restyling the UI with content/main/ui/theme.yaml' },
      {
        type: 'paragraph',
        text: 'Change the look of buttons, dialogue boxes, nameplates, choices and fonts without editing TSX. In PeriBerri Studio, choose Scene > Edit UI Theme, or Pick UI below the preview to click a single element. The running preview follows each edit, and the file wins over the look your code sets.',
      },
      {
        type: 'code',
        language: 'text',
        filename: 'content/main/ui/theme.yaml',
        code: `tokens:
  fontFamily: Georgia, serif
  accentColor: "#0ea5e9"
novel:
  window:
    backgroundColor: rgba(255, 255, 255, 0.94)
    height: 220
elements:
  start-button:
    borderRadius: 12
    hovered:
      backgroundColor: "#fde047"`,
      },
      { type: 'heading', level: 2, id: 'tsx-components', text: 'Building custom HUDs and menus in TSX' },
      {
        type: 'paragraph',
        text: 'For your own layouts, write components with @periberri/gui. It uses React-style hooks and Flexbox, and draws through hal.gpu rather than the DOM. DialoguePresenterView from @periberri/novel shows the dialogue as a window or as a small overlay, depending on DialogueConfig.presentation.',
      },
      {
        type: 'code',
        language: 'tsx',
        filename: 'src/GameHud.tsx',
        code: `import { Box, Col, Text, useTableRows } from '@periberri/gui';
import { DialoguePresenterView, SpeechChannelTable } from '@periberri/novel';

export function GameHud({ onAdvance }: { onAdvance?: () => void }) {
  const channels = useTableRows(SpeechChannelTable);
  const radio = channels.find((c) => c.channelId === 'comms');

  return (
    <Box style={{ position: 'absolute', left: 0, top: 0, right: 0, bottom: 0 }}>
      <DialoguePresenterView channelId="main" onAdvance={onAdvance} />
      {radio && radio.plainText.length > 0 ? (
        <Col
          style={{
            position: 'absolute',
            top: 24,
            right: 24,
            width: 280,
            padding: 12,
            backgroundColor: 'rgba(15, 23, 42, 0.85)',
            borderRadius: 8,
          }}
        >
          <Text fontSize={12} color="#38bdf8">{radio.displayName || radio.speakerId}</Text>
          <Text fontSize={14} color="#f8fafc">{radio.plainText}</Text>
        </Col>
      ) : null}
    </Box>
  );
}`,
      },
      { type: 'heading', level: 2, id: 'backlog-and-saves', text: 'Saves and backlog' },
      {
        type: 'paragraph',
        text: 'NovelController takes a snapshot of the session at the start of every line and keeps the last 64 by default.',
      },
      {
        type: 'list',
        items: [
          {
            lead: 'Saving',
            text: 'A save uses the snapshot from the start of the current line, so saving in the middle of a transition is safe. Your code writes the data to storage.',
          },
          {
            lead: 'Backlog jump',
            text: 'jumpToBacklogEntry() returns to a line that still has a snapshot, along with the story flags and stage at that point.',
          },
        ],
      },
      { type: 'heading', level: 2, id: 'focus', text: 'Keyboard and gamepad focus' },
      {
        type: 'paragraph',
        text: 'GuiRoot can move focus to the nearest button in a direction. Call moveFocus() and activateFocused() from your input handling; they are not bound to any key by default.',
      },
      { type: 'heading', level: 2, id: 'scene-layers', text: 'Layers of a scene' },
      {
        type: 'paragraph',
        text: 'A scene lists the layers of its UI under ui. SceneUi maps each name to a component. With defineUiLayer(), a layer has settings that you can change for each scene in the Inspector.',
      },
      {
        type: 'code',
        language: 'tsx',
        filename: 'src/ui/layers.tsx',
        code: `import { t, type SceneUiLayerDef } from '@periberri/core';
import { Box, defineUiLayer, SceneUi, Text } from '@periberri/gui';

const Minimap = defineUiLayer({ size: t.range(80, 400, 176) }, ({ size }) => (
  <Box style={{ position: 'absolute', right: 24, top: 24, width: size, height: size }}>
    <Text fontSize={12}>Map</Text>
  </Box>
));

export function GameUi({ layers }: { layers: readonly SceneUiLayerDef[] }) {
  return <SceneUi layers={layers} components={{ Minimap }} />;
}`,
      },
      { type: 'heading', level: 2, id: 'ui-without-code', text: 'Building a layer in Studio' },
      {
        type: 'paragraph',
        text: 'Studio edits the layers in .ui.tsx files for you. Press + on the UI row of the scene tree to make one, and + on a part to add a text, a button, an image or a meter. Drag the parts to move them, and set their values in the Inspector. The running preview follows each edit, and so it does when you type into the code.',
      },
      {
        type: 'code',
        language: 'tsx',
        filename: 'content/main/ui/vitals.ui.tsx',
        code: `import { Button, Col, Meter, Text, useProcedureByName, useResource, useUiTexts } from '@periberri/gui';
import { Hero } from '../../../src/hero.ts';

export function Vitals() {
  const hero = useResource(Hero);
  const t = useUiTexts();
  const call = useProcedureByName();
  return (
    <Col id="vitals" style={{ position: 'absolute', left: 24, top: 24, gap: 8 }}>
      <Text>{t('hud-hp', { hp: hero.hp })}</Text>
      <Meter value={hero.hp} max={hero.maxHp} />
      {hero.hp < hero.maxHp && <Button id="heal" label="Heal" onClick={() => call('hero.heal', { by: 10 })} />}
    </Col>
  );
}`,
      },
      {
        type: 'paragraph',
        text: 'It is a component like any other, so conditions, loops and hooks work, and TypeScript checks it. Studio writes the imports and hooks that a value needs, and leaves the rest of your code as it is. What a condition or a loop makes can be edited in the Inspector, but moved and deleted only in the code.',
      },
      {
        type: 'paragraph',
        text: 'Exported components from src/ are in the same menu when their props have simple types such as string and number. Studio makes fields of the props, and lets you put other parts into one that takes children.',
      },
      { type: 'heading', level: 2, id: 'show-the-ui', text: 'Putting the UI on the screen' },
      {
        type: 'paragraph',
        text: 'GameUi draws the layers of the open scene and passes the pointer to them. Render it after your scene, so that it ends up on top.',
      },
      {
        type: 'code',
        language: 'tsx',
        filename: 'src/main.tsx',
        code: `import { defineGame, defineProcedure, defineResource, t } from '@periberri/core';
import { Box, defineUiLayer, GameUi } from '@periberri/gui';

const Hero = defineResource('Hero', { hp: t.f32(40), maxHp: t.f32(60) });
const Flow = defineResource('Flow', { mode: t.str('field') });

const heal = defineProcedure<{ by: number }>({
  name: 'hero.heal',
  run({ store }, { by }) {
    const hero = store.resource(Hero);
    hero.set({ hp: Math.min(hero.get().maxHp, hero.get().hp + by) });
  },
});

export const Minimap = defineUiLayer({ size: t.range(80, 400, 176) }, ({ size }) => (
  <Box style={{ width: size, height: size, backgroundColor: '#1e293b' }} />
));

let ui: GameUi | undefined;

export default defineGame({
  title: 'Menu',
  resources: [Hero, Flow],
  procedures: [heal],
  onInit(app) {
    if (app.hal) ui = new GameUi(app);
  },
  onRender(_app, _alpha, frameDt) {
    ui?.render(frameDt);
  },
});`,
      },
      { type: 'heading', level: 2, id: 'ui-shaders', text: 'Drawing with shaders' },
      {
        type: 'paragraph',
        text: 'style.shader paints a box with a WGSL function of your own. style.filter takes an element with everything in it, and draws it again through your function. The same code runs in the browser and in native builds.',
      },
      {
        type: 'code',
        language: 'tsx',
        filename: 'src/ui/wave.tsx',
        code: `import { Box, type GuiChild, type GuiFilter } from '@periberri/gui';

const wave: GuiFilter = {
  code: \`fn shade(input: GuiShaderInput) -> vec4f {
    let shift = sin(input.position.y * 0.15) * 8.0;
    return guiContent(input.position + vec2f(shift, 0.0));
  }\`,
  bleed: 10,
};

export function Wave({ children }: { children?: GuiChild }) {
  return <Box style={{ filter: wave }}>{children}</Box>;
}`,
      },
      {
        type: 'paragraph',
        text: 'guiContent() reads the element. guiBackdrop() reads the picture that the game gave to setBackdrop() of its GpuGuiRenderer, for effects such as glass. bleed is how many units past the box the result may reach.',
      },
      { type: 'heading', level: 2, id: 'ui-in-3d', text: 'A UI inside a 3D scene' },
      {
        type: 'paragraph',
        text: 'GuiPanel3D draws a UI onto a flat panel that you place in a Scene3D, such as a computer screen or a sign. pointAt() turns a point of the screen into a point of the panel, so that its buttons can be clicked.',
      },
    ],
  },

  // 9. languages-and-fonts
  {
    slug: 'languages-and-fonts',
    part: 'guide',
    group: 'Building Games',
    order: 9,
    title: 'Languages & Fonts',
    shortTitle: 'Languages & Fonts',
    summary:
      'Show your game in several languages, let the player switch between them, and ship your own fonts.',
    blocks: [
      { type: 'heading', level: 2, id: 'declare-languages', text: 'Declaring the languages' },
      {
        type: 'paragraph',
        text: 'List the languages under locales in periberri.yaml. Each one has a file under content/main/locales/, and a build turns it into lang-<locale>.pak. The language of defaultLocale comes first in app.locales.',
      },
      {
        type: 'code',
        language: 'text',
        filename: 'content/main/locales/en.ftl',
        code: `menu-start = Start
menu-volume = Volume { $volume }
harbor-found = You found { $count } shells.`,
      },
      {
        type: 'paragraph',
        text: 'A message can contain values such as { $volume }. Plurals and selectors of Fluent are not supported. The same ID in two files is an error.',
      },
      { type: 'heading', level: 2, id: 'read-texts', text: 'Reading texts in code' },
      {
        type: 'paragraph',
        text: 'LocaleTexts loads the packs of all languages. Until open() has finished, get() throws, so check ready first.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/texts.ts',
        code: `import type { GameApp } from '@periberri/core';
import { LocaleTexts } from '@periberri/dialogue';

export async function openTexts(app: GameApp): Promise<LocaleTexts<string>> {
  const texts = new LocaleTexts(app.locales);
  if (app.hal) await texts.open(app.hal.storage);
  return texts;
}

export function describeVolume(texts: LocaleTexts<string>, volume: number): string {
  return texts.ready ? texts.get('menu-volume', { volume }) : '';
}`,
      },
      {
        type: 'paragraph',
        text: 'Set texts.locale to change the language. Studio calls onLocaleChange of defineGame() when you pick a language in View > Preview Locale, so handle it there as well.',
      },
      {
        type: 'paragraph',
        text: 'For dialogue, pass localeResolver: (id) => texts.find(id) to DialogueRunner. With NovelController, call reloadTexts() after a change, so that the line on the screen changes too. The Visual novel template does all of this.',
      },
      { type: 'heading', level: 2, id: 'ship-fonts', text: 'Shipping your own fonts' },
      {
        type: 'paragraph',
        text: 'Put a .ttf or .otf file into content/main/assets/fonts/. It is loaded before the game starts, in the preview, on the web and in native builds. Name it by the family inside the file, not by its file name.',
      },
      {
        type: 'code',
        language: 'text',
        filename: 'content/main/ui/theme.yaml',
        code: `tokens:
  fontFamily: Klee One, serif`,
      },
      {
        type: 'paragraph',
        text: 'The first font of the list that is there is used. You can also name a font of the player’s machine, but it is not shipped with the game and may be missing there.',
      },
      {
        type: 'callout',
        tone: 'caution',
        title: 'Check the license',
        text: 'Many fonts may be used on your machine but not shipped with a game. The build warns about a font that forbids embedding. It cannot check the other terms.',
      },
    ],
  },

  // 10. rendering
  {
    slug: 'rendering',
    part: 'guide',
    group: 'Building Games',
    order: 10,
    title: '2D & 3D Rendering',
    shortTitle: '2D & 3D Rendering',
    summary:
      'Draw 3D scenes, add your own passes to the render graph, and lay out Japanese and vertical text.',
    blocks: [
      { type: 'heading', level: 2, id: 'scene-renderer', text: 'Drawing a 3D scene' },
      {
        type: 'paragraph',
        text: 'Scene3DRenderer draws a tree of meshes, lights and sprites with WebGPU. It supports a sun, up to 8 point lights, fog, glass, outlines and baked ambient occlusion. It does not draw shadow maps. The Urban Deathmatch example is built on it.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/main.ts',
        code: `import { defineGame } from '@periberri/core';
import {
  boxGeometry3D,
  Material3D,
  MeshNode3D,
  PerspectiveCamera3D,
  Scene3D,
  Scene3DRenderer,
} from '@periberri/render';

const renderer = new Scene3DRenderer();
const camera = new PerspectiveCamera3D(60, 16 / 9);
camera.position = [3, 2, 5];
camera.lookAt([0, 0, 0]);

const scene = new Scene3D();
const crate = new MeshNode3D(boxGeometry3D(1, 1, 1), new Material3D({ color: [0.9, 0.5, 0.2] }));
scene.add(crate);
let angle = 0;

export default defineGame({
  title: 'Crate',
  onInit({ hal }) {
    if (!hal) return;
    renderer.attachGpu(hal.gpu);
    renderer.setSize(hal.gpu.width, hal.gpu.height);
    hal.window.onResize(({ width, height, dpr }) => {
      renderer.setSize(width * dpr, height * dpr);
    });
  },
  onFixedTick(_app, dt) {
    angle += dt;
  },
  onRender() {
    crate.setRotationFromEuler(0, angle, 0);
    renderer.render(scene, camera);
  },
});`,
      },
      { type: 'heading', level: 2, id: 'unified-2d-3d', text: 'The render graph' },
      {
        type: 'paragraph',
        text: 'RenderGraph runs passes in the order you add them: sprites, tilemaps, 9-slice panels, text and skinned meshes. The Mini Arena example draws with SpriteBatchPass, and Meme Quest adds TilemapPass and TransitionPostPass. The other passes have been run only in tests without a real GPU, so treat them as experimental.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/renderSetup.ts',
        code: `import type { GpuDevice } from '@periberri/hal';
import { Camera3D, RenderGraph, SkinnedMeshPass, SpriteBatchPass } from '@periberri/render';

export function createSceneGraph(gpu: GpuDevice) {
  const camera = new Camera3D();
  camera.fovYRad = (55 * Math.PI) / 180;
  camera.setLookAt([0, 4, 10], [0, 1, 0]);

  const graph = new RenderGraph(gpu);
  graph.addPass(new SkinnedMeshPass(camera));
  graph.addPass(new SpriteBatchPass());
  return { graph, camera };
}`,
      },
      { type: 'heading', level: 2, id: 'character-rigs', text: 'Characters' },
      {
        type: 'paragraph',
        text: 'ActorTable stores each character’s pose, expression and mouth opening. ActorCompositor reads it to pick the layers of a 2D portrait and to blink. Nothing draws VRM characters from this table yet. parseGlbMeshAndSkin() can read the first mesh and skin from a GLB or VRM file, without its materials or animations.',
      },
      { type: 'heading', level: 2, id: 'typography', text: 'Japanese and vertical text layout' },
      {
        type: 'paragraph',
        text: 'layoutText() and sliceVisibleGlyphs() work out line breaks, Japanese kinsoku rules, ruby and vertical text before the first character appears, so words do not jump to the next line while the text is being revealed. You need to supply the font atlas to draw the result.',
      },
    ],
  },

  // 11. levels
  {
    slug: 'levels',
    part: 'guide',
    group: 'Building Games',
    order: 11,
    title: 'Levels & Navigation',
    shortTitle: 'Levels & Navigation',
    summary:
      'Describe a level as boxes and terrain, and compute collisions and walkable paths from it.',
    blocks: [
      { type: 'heading', level: 2, id: 'level-data', text: 'Describing a level' },
      {
        type: 'paragraph',
        text: 'LevelData is plain data. solids are the boxes that stand in the level, such as walls and crates, with their corners in meters. buildTerrain() makes the ground, and its controlPoints raise hills.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/courtyard/level.ts',
        code: `import {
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

export const courtyard: LevelData = {
  id: 'harbor_courtyard',
  size: 40,
  playArea: { x: [-20, 20], z: [-20, 20] },
  terrain: buildTerrain({ width: 40, depth: 40, spacing: 2 }),
  solids,
  spawns: [[0, 0, -5]],
  boxIndex: buildLevelBoxIndex(solids),
};

export const nav = bakeTacticalNav(courtyard);

// The way around the wall
export const route = findPath(nav, [0, 0, -5], [0, 0, 5]);`,
      },
      { type: 'heading', level: 2, id: 'collisions', text: 'Collisions' },
      {
        type: 'paragraph',
        text: 'buildLevelBoxIndex() makes a BoxIndex for collisions and raycasts. Draw the same solids, and what you see and what you hit come from the same boxes. Ambient occlusion is a separate step: bakeStaticAoAtlas() in @periberri/render.',
      },
      { type: 'heading', level: 2, id: 'baked-navigation', text: 'Pathfinding and cover spots' },
      {
        type: 'paragraph',
        text: 'bakeTacticalNav() builds walkable grids over terrain and floors, linked by the doorways, stairs and ladders in the level, and finds places to take cover. findPath() searches them. encodeBakedNav() saves the result as bytes, so you can compute it ahead of time.',
      },
    ],
  },

  // 12. audio
  {
    slug: 'audio',
    part: 'guide',
    group: 'Building Games',
    order: 12,
    title: 'Audio & Voice',
    shortTitle: 'Audio & Voice',
    summary:
      'Mix music, ambience, effects and voices, move characters’ mouths with their voice, and synthesize sound effects.',
    blocks: [
      { type: 'heading', level: 2, id: 'audio-mixer', text: 'Four-bus audio mixer' },
      {
        type: 'paragraph',
        text: 'AudioMixer plays 48 kHz sample arrays. Read 16-bit WAV files with decodeWav(), and Ogg Vorbis with hal.audio.decode(). mixer.placed plays sounds at places round the listener. Connect the output with attachSink().',
      },
      {
        type: 'table',
        headers: ['Bus', 'Typical use', 'Features'],
        rows: [
          ['BGM', 'Music tracks', 'Crossfades, sample-accurate loop points'],
          ['BGS', 'Ambient beds (rain, wind, crowd)', 'Several loops at once, with crossfades'],
          ['SE', 'Footsteps, UI clicks, impacts', 'Any number of overlapping clips'],
          ['Voice', 'Spoken character dialogue', 'Per-character volume/mute controls and lip-sync envelope'],
        ],
      },
      { type: 'heading', level: 2, id: 'playing-sounds', text: 'Playing sounds' },
      {
        type: 'paragraph',
        text: 'A browser stays silent until the player clicks or presses a key. attachSink() waits for that by itself, and hal.audio.running tells you whether sound is playing.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/audio/music.ts',
        code: `import { AudioMixer, decodeWav } from '@periberri/audio';
import type { AssetManager } from '@periberri/asset';
import type { HalBundle } from '@periberri/hal';

export async function startMusic(hal: HalBundle, assets: AssetManager): Promise<AudioMixer> {
  const mixer = new AudioMixer();
  await mixer.attachSink(hal.audio);

  const theme = assets.getSlice('content/main/assets/audio/theme.ogg');
  const click = assets.getSlice('content/main/assets/audio/click.wav');
  if (theme) mixer.playBgm(await hal.audio.decode(theme), { loop: true, crossfadeSec: 1.5 });
  if (click) mixer.playSe(decodeWav(click), { gain: 0.8 });

  mixer.setBusVolume('bgm', 0.6);
  return mixer;
}`,
      },
      {
        type: 'paragraph',
        text: 'Every platform reads Ogg Vorbis, except Safari before 18.4. Only browsers read other compressed formats, such as AAC. In native builds, sound is about 16 ms late, and it has been heard on macOS only so far.',
      },
      { type: 'heading', level: 2, id: 'voice-lipsync', text: 'Per-character voice buses and lip-sync' },
      {
        type: 'paragraph',
        text: 'Each character has a volume and a mute switch. syncVoiceToActors() writes the current loudness of each voice to ActorTable.mouthOpen. Call it every frame. Muting a character also stops their mouth.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/audioSetup.ts',
        code: `import { AudioMixer, syncVoiceToActors } from '@periberri/audio';
import type { WorldStore } from '@periberri/core';

export function createAudio() {
  const mixer = new AudioMixer(48000);
  mixer.setSpeakerVolume('alice', 0.9);
  mixer.setSpeakerMuted('protagonist', true);
  return mixer;
}

// Call once per frame
export function updateMouths(mixer: AudioMixer, store: WorldStore) {
  syncVoiceToActors(mixer, store);
}`,
      },
      { type: 'heading', level: 2, id: 'procedural-sfx', text: 'Procedural sound synthesis' },
      {
        type: 'paragraph',
        text: 'synthesizeSfx() makes impacts, chimes and other effects from a short recipe, with no audio file. The same recipe and seed give the same sound, and changing the seed gives a variation.',
      },
    ],
  },

  // 13. ai-and-npcs
  {
    slug: 'ai-and-npcs',
    part: 'guide',
    group: 'Building Games',
    order: 13,
    title: 'NPC Behaviors',
    shortTitle: 'NPC Behaviors',
    summary:
      'Write what an NPC decides, choose between targets, and pause it for cutscenes or stuns.',
    blocks: [
      { type: 'heading', level: 2, id: 'multi-channel-ai', text: 'Writing an NPC' },
      {
        type: 'paragraph',
        text: 'An agent has channels, such as movement and interaction, and decides what to do on each one separately. It also has memory, and a ttl field forgets its value after the time you set.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/ai/guardNpc.ts',
        code: `import { defineAgent, scoreBest, ttl } from '@periberri/ai';

interface GuardWorld {
  readonly waypoints: readonly { readonly id: string; readonly priority: number; readonly x: number; readonly z: number }[];
}

export const CourtyardGuard = defineAgent({
  name: 'CourtyardGuard',
  channels: ['locomotion', 'interact'] as const,
  memory: {
    lastHeardId: ttl<string>(4.0, { initial: '' }),
  },
  decide(ctx: { world: GuardWorld; channels: { set: (ch: 'locomotion' | 'interact', intent: unknown) => void } }) {
    const pick = scoreBest(ctx.world.waypoints, (pt) => pt.priority);
    if (pick) {
      ctx.channels.set('locomotion', { targetX: pick.item.x, targetZ: pick.item.z });
    }
  },
});`,
      },
      { type: 'heading', level: 2, id: 'fsm-and-utility', text: 'Choosing between options' },
      {
        type: 'paragraph',
        text: 'scoreBest() returns the candidate with the highest score. To stop an NPC from switching back and forth between two similar targets, pass the current one as currentId with getId and a stickyBonus. For behavior with clear stages, ctx.fsm() is a state machine that can wait before changing state.',
      },
      { type: 'heading', level: 2, id: 'interrupting-ai', text: 'Interrupting NPCs for cutscenes and stuns' },
      {
        type: 'paragraph',
        text: 'interruptEntity() takes over some or all channels at once, for a conversation, a stun or a cutscene. The agent’s onInterrupt runs so that it can clean up. Call release() to hand control back. If you set a duration instead, call tickChannelOverrides() every frame so that it can run out.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/ai/cutscenePause.ts',
        code: `import { interruptEntity } from '@periberri/ai';
import type { EntityId, WorldStore } from '@periberri/core';

export function pauseGuardForDialogue(store: WorldStore, guardId: EntityId) {
  const hold = interruptEntity(store, guardId, {
    channels: ['locomotion', 'interact'],
    reason: 'dialogue_active',
  });

  // Call later when the conversation finishes
  return () => hold.release();
}`,
      },
    ],
  },

  // 14. saving
  {
    slug: 'saving',
    part: 'guide',
    group: 'Building Games',
    order: 14,
    title: 'Saves & Settings',
    shortTitle: 'Saves & Settings',
    summary:
      'Decide what belongs in a save, write it to a slot, and keep old saves working after an update.',
    blocks: [
      { type: 'heading', level: 2, id: 'choose-lifetime', text: 'Choosing what is saved' },
      {
        type: 'paragraph',
        text: 'The lifetime of a table or resource decides where it goes. Use session for one playthrough, such as the inventory. Use profile for what stays across all of them, such as settings and achievements. scene and ephemeral are not saved.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/progress.ts',
        code: `import { defineResource, t } from '@periberri/core';

export const Journey = defineResource('Journey', {
  chapter: t.i32(1),
  shells: t.i32(0),
}, { lifetime: 'session' });

export const Settings = defineResource('Settings', {
  volume: t.range(0, 1, 0.8),
  locale: t.str('en'),
}, { lifetime: 'profile' });`,
      },
      { type: 'heading', level: 2, id: 'write-and-read', text: 'Writing and reading a slot' },
      {
        type: 'paragraph',
        text: 'saveLifetime() turns that state into bytes, and hal.storage keeps them under a name you choose. In a browser they go into IndexedDB, and in a native build into a file.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/saves.ts',
        code: `import type { WorldStore } from '@periberri/core';
import type { AssetStorage } from '@periberri/hal';
import { Journey, Settings } from './progress.ts';

export async function saveGame(store: WorldStore, storage: AssetStorage, slot: string) {
  await storage.writeSave(slot, store.saveLifetime('session'));
}

export async function loadGame(store: WorldStore, storage: AssetStorage, slot: string): Promise<boolean> {
  const bytes = await storage.readSave(slot);
  if (!bytes) return false;
  // Only tables and resources the store already knows are filled.
  store.resource(Journey);
  store.loadLifetime('session', bytes);
  return true;
}

export async function loadSettings(store: WorldStore, storage: AssetStorage) {
  const bytes = await storage.readSave('settings');
  store.resource(Settings);
  if (bytes) store.loadLifetime('profile', bytes);
}`,
      },
      {
        type: 'paragraph',
        text: 'listSaves() gives the names of all slots, and deleteSave() removes one. loadLifetime() throws when the bytes are damaged. The values of that lifetime are then back at their defaults, so catch the error and return to the title screen.',
      },
      { type: 'heading', level: 2, id: 'scene-after-load', text: 'Restoring the scene' },
      {
        type: 'paragraph',
        text: 'A session save does not contain the open scene. Keep its id and the position of the player in a session resource, call app.openScene() after loading, and then move the player there.',
      },
      { type: 'heading', level: 2, id: 'update-saves', text: 'Saves from older versions' },
      {
        type: 'paragraph',
        text: 'Fields are matched by name. A new field gets its default. A field whose type changed goes back to its default too, and a field you removed is ignored. Renaming a field therefore loses its value.',
      },
      { type: 'heading', level: 2, id: 'save-location', text: 'Where saves are kept' },
      {
        type: 'paragraph',
        text: 'Saves are kept apart for each game by bundle.identifier in periberri.yaml. Without it, the name of the project folder is used. Set the identifier before you release, because changing it later hides the saves players already have.',
      },
    ],
  },

  // 15. networking
  {
    slug: 'networking',
    part: 'guide',
    group: 'Building Games',
    order: 15,
    title: 'Networking & Multiplayer',
    shortTitle: 'Networking & Multiplayer',
    summary:
      'Send HTTP requests, keep a WebSocket open, and connect players directly to each other in a room.',
    blocks: [
      { type: 'heading', level: 2, id: 'what-works-where', text: 'What works where' },
      {
        type: 'table',
        headers: ['Feature', 'Browser', 'Native builds'],
        rows: [
          ['HTTP requests with hal.net.fetch', 'Yes', 'Yes'],
          ['WebSocket with hal.net.connectWebSocket', 'Yes', 'Yes'],
          ['Rooms with joinRoom', 'Yes', 'Not available yet'],
        ],
      },
      { type: 'heading', level: 2, id: 'http-requests', text: 'HTTP requests' },
      {
        type: 'paragraph',
        text: 'hal.net.fetch works like fetch in a browser. Import FormData, Headers and the other classes from @periberri/fetch in every file that uses them, because the global ones are not accepted. In a native game, a URL has to be complete.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/scores.ts',
        code: `import type { HalBundle } from '@periberri/hal';

interface ScoreEntry {
  readonly name: string;
  readonly points: number;
}

export async function sendScore(hal: HalBundle, entry: ScoreEntry): Promise<readonly ScoreEntry[]> {
  const response = await hal.net.fetch('https://game.example/scores', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(entry),
  });
  if (!response.ok) throw new Error(\`The server answered \${response.status}\`);
  return response.json<ScoreEntry[]>();
}`,
      },
      { type: 'heading', level: 2, id: 'websockets', text: 'WebSocket' },
      {
        type: 'paragraph',
        text: 'connectWebSocket() returns a channel. Each of its on… methods returns a function that removes the listener again.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/chat.ts',
        code: `import type { HalBundle } from '@periberri/hal';

export function openChat(hal: HalBundle, onLine: (line: string) => void) {
  const socket = hal.net.connectWebSocket('wss://game.example/chat');
  socket.onOpen(() => socket.send('hello'));
  socket.onMessage((data) => {
    if (typeof data === 'string') onLine(data);
  });
  return socket;
}`,
      },
      { type: 'heading', level: 2, id: 'rooms', text: 'Rooms' },
      {
        type: 'paragraph',
        text: 'joinRoom() connects up to eight players directly. The first one to join is the host. The host is connected to every guest, and a guest only to the host. When the host leaves, the room ends.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/online.ts',
        code: `import type { HalBundle } from '@periberri/hal';
import { joinRoom, packFieldEnvelope, structOf, unpackFieldEnvelope, f32, str } from '@periberri/net';

const Position = structOf({ player: str, x: f32, z: f32 });

export async function enterRoom(hal: HalBundle, name: string) {
  const room = await joinRoom(hal.net, { server: 'https://game.example', room: name });

  room.onPacket(({ peerId, data }) => {
    const { player, x, z } = unpackFieldEnvelope(Position, data);
    console.log(\`\${player} (\${peerId}) is at \${x}, \${z}\`);
  });
  room.onClose(() => console.log('The room has ended'));

  return {
    room,
    sendPosition: (player: string, x: number, z: number) =>
      room.broadcast(packFieldEnvelope(Position, { player, x, z }), 'unreliable'),
  };
}`,
      },
      {
        type: 'list',
        items: [
          {
            lead: 'reliable',
            text: 'Arrives, and in order. Use it for events, such as a hit or a chat line.',
          },
          {
            lead: 'unreliable',
            text: 'May be lost or arrive late. Use it for values you send again soon, such as positions.',
          },
        ],
      },
      {
        type: 'paragraph',
        text: 'joinRoom() rejects with a JoinRoomError. Its reason is full, signaling when the server cannot be reached, or peer when the host cannot be reached.',
      },
      { type: 'heading', level: 2, id: 'signaling-server', text: 'The signaling server' },
      {
        type: 'paragraph',
        text: 'Players need a server to find each other. After that, the data of the game goes directly between them. @periberri/net has such a server for Cloudflare Workers in src/cloudflare/worker.ts, and wrangler.jsonc of the Urban Deathmatch example shows how to set it up. SignalRoom holds the same rules for a server of your own.',
      },
      {
        type: 'callout',
        tone: 'note',
        title: 'Not tested on the open internet yet',
        text: 'The server has been run with wrangler dev only, and connections between different networks are untested. The engine has no prediction or lag compensation.',
      },
      { type: 'heading', level: 2, id: 'try-locally', text: 'Testing without a server' },
      {
        type: 'paragraph',
        text: 'LoopbackRooms from @periberri/net stands in for hal.net, so a test can put a host and guests into one process.',
      },
    ],
  },

  // 16. portable-code
  {
    slug: 'portable-code',
    part: 'guide',
    group: 'Building Games',
    order: 16,
    title: 'Portable Code & Workers',
    shortTitle: 'Portable Code & Workers',
    summary:
      'Write code that runs in the browser and in native builds, and move heavy work to another thread.',
    blocks: [
      { type: 'heading', level: 2, id: 'use-the-hal', text: 'Reaching the platform through app.hal' },
      {
        type: 'paragraph',
        text: 'A native game has no browser, and a browser has no Node.js. A game therefore uses only what every platform has. Previews and builds check this before they start, and name the place and the replacement when they find something else.',
      },
      {
        type: 'table',
        headers: ['Instead of', 'Use'],
        rows: [
          ['document, canvas', 'hal.gpu, GpuCanvas or @periberri/gui'],
          ['window.innerWidth, devicePixelRatio', 'hal.window.width and hal.window.dpr'],
          ['requestAnimationFrame', 'onRender of defineGame()'],
          ['addEventListener for keys and the mouse', 'app.actions or hal.input'],
          ['localStorage, indexedDB', 'hal.storage'],
          ['fetch', 'hal.net.fetch'],
          ['AudioContext', 'AudioMixer with hal.audio'],
          ['location, history', 'hal.page, which is null in native builds'],
        ],
      },
      {
        type: 'paragraph',
        text: 'Besides the language itself, you can use console, performance, crypto, URL, TextEncoder, TextDecoder, structuredClone, AbortController and the timers.',
      },
      { type: 'heading', level: 2, id: 'draw-shapes', text: 'Drawing shapes and text yourself' },
      {
        type: 'paragraph',
        text: 'GpuCanvas has the calls of a 2D canvas and draws through hal.gpu, so the same code works everywhere. Your First Game uses it.',
      },
      { type: 'heading', level: 2, id: 'workers', text: 'Moving work to another thread' },
      {
        type: 'paragraph',
        text: 'Import a worker with ?worker&inline at the end of its path. It then runs on a thread of its own, in browsers and in native builds.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/paths.worker.ts',
        code: `export interface PathRequest {
  readonly from: number;
  readonly to: number;
}

onmessage = ({ data }: MessageEvent<PathRequest>) => {
  let cost = 0;
  for (let step = data.from; step < data.to; step++) cost += Math.sqrt(step);
  postMessage(cost);
};`,
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/paths.ts',
        code: `import type { PathRequest } from './paths.worker.ts';
import PathsWorker from './paths.worker.ts?worker&inline';

export function askForCost(request: PathRequest, onCost: (cost: number) => void) {
  const worker = new PathsWorker();
  worker.onmessage = ({ data }: MessageEvent<number>) => {
    onCost(data);
    worker.terminate();
  };
  worker.postMessage(request);
}`,
      },
      {
        type: 'paragraph',
        text: 'TypeScript needs to know what such an import gives. Add this declaration once per project.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/env.d.ts',
        code: `declare module '*?worker&inline' {
  const WorkerConstructor: new () => Worker;
  export default WorkerConstructor;
}`,
      },
      {
        type: 'paragraph',
        text: 'A worker has no hal and does not share app.store. Send it what it needs, and apply its answer in onFixedTick. Workers have been tried in browsers and on macOS, not on Windows, Linux or iOS.',
      },
    ],
  },

  // 17. assets
  {
    slug: 'assets',
    part: 'guide',
    group: 'Shipping',
    order: 17,
    title: 'Assets & Pipeline',
    shortTitle: 'Assets & Pipeline',
    summary:
      'Load files from the packs of your game, and generate assets with your own scripts before each build.',
    blocks: [
      { type: 'heading', level: 2, id: 'where-assets-go', text: 'Where assets go' },
      {
        type: 'paragraph',
        text: 'Put images, models, audio and fonts under content/main/assets/. A build packs every file there into boot.pak as it is. Preview and Run Native pack them too, so the game always reads its files in the same way.',
      },
      {
        type: 'paragraph',
        text: 'Files in the wrong place, and paths in code that lead nowhere, stop the build with a message. Nothing goes missing without notice.',
      },
      { type: 'heading', level: 2, id: 'load-assets', text: 'Loading them in the game' },
      {
        type: 'paragraph',
        text: 'Read the pack once, and look up each file by its path from the project folder.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/loadSounds.ts',
        code: `import { AssetManager } from '@periberri/asset';
import { decodeWav, type AudioClip } from '@periberri/audio';
import type { HalBundle } from '@periberri/hal';

export async function openAssets(hal: HalBundle): Promise<AssetManager> {
  const assets = new AssetManager();
  assets.mountPak('boot.pak', await hal.storage.readPak('boot.pak'));
  return assets;
}

export function loadDoorSound(assets: AssetManager): AudioClip {
  const file = assets.getSlice('content/main/assets/audio/door.wav');
  if (!file) throw new Error('door.wav is not among the assets');
  return decodeWav(file);
}`,
      },
      {
        type: 'table',
        headers: ['File', 'How to read it'],
        rows: [
          ['.png', 'decodePng() of @periberri/asset. The UI loads images by path without your help'],
          ['.wav, 16-bit', 'decodeWav() of @periberri/audio'],
          ['.ogg', 'hal.audio.decode()'],
          ['.glb', 'parseGlbMeshAndSkin() of @periberri/addons-gltf'],
          ['.vrm', 'loadVrm() of @periberri/addons-vrm'],
          ['.ttf, .otf', 'Loaded before the game starts. See Languages & Fonts'],
        ],
      },
      { type: 'heading', level: 2, id: 'pipeline', text: 'Making assets with scripts' },
      {
        type: 'paragraph',
        text: 'Steps under pipeline run before the assets are packed. Use them to render sounds, draw sprite sheets or convert files from other tools.',
      },
      {
        type: 'code',
        language: 'text',
        filename: 'periberri.yaml',
        code: `pipeline:
  sfx:
    run: tools/sfx.ts
    inputs: [tools/recipes/*.json]
    outputs: [content/main/assets/audio/sfx]
  atlas:
    run: tools/atlas.ts
    inputs: [art/*.png]
    outputs: [content/main/assets/images/atlas.png]
    dependsOn: [sfx]`,
      },
      {
        type: 'paragraph',
        text: 'run names a module whose default export does the work. Node.js runs it, so it can use node:fs and npm packages that are installed for it.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'tools/sfx.ts',
        code: `import { copyFileSync, mkdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { PipelineStepContext } from '@periberri/builder';

export default function copyRecipes({ inputs, outputs }: PipelineStepContext) {
  const folder = outputs[0]!;
  mkdirSync(folder, { recursive: true });
  for (const file of inputs.filter((path) => path.endsWith('.json'))) {
    copyFileSync(file, join(folder, basename(file)));
  }
}`,
      },
      { type: 'heading', level: 2, id: 'when-steps-run', text: 'When a step runs again' },
      {
        type: 'paragraph',
        text: 'A step runs again when its settings, its inputs or its outputs changed. periberri.lock.yaml remembers the last run. Commit that file if you also commit the outputs, so that a fresh checkout does not make them again.',
      },
      {
        type: 'callout',
        tone: 'caution',
        title: 'List every input',
        text: 'The module in run counts as an input, but files it imports do not. If a file is missing from inputs, changing it does not run the step, and the build uses old outputs.',
      },
    ],
  },

  // 18. testing
  {
    slug: 'testing',
    part: 'guide',
    group: 'Shipping',
    order: 18,
    title: 'Testing Your Game',
    shortTitle: 'Testing Your Game',
    summary:
      'Play your game from a test: press keys, click buttons, wait for something to happen, and check the result.',
    blocks: [
      { type: 'heading', level: 2, id: 'run-tests', text: 'Running tests' },
      {
        type: 'paragraph',
        text: 'Name a test file *.test.ts or *.test.tsx and put it next to the code it tests. Build > Run Tests in the Studio desktop app runs them all. The file list marks each file as passed or failed, and a button on its row runs only that file.',
      },
      {
        type: 'paragraph',
        text: 'Studio brings Vitest with it, so the project needs no node_modules/ and no configuration. Tests run in Node.js, without a window or a GPU.',
      },
      { type: 'heading', level: 2, id: 'play-the-game', text: 'Playing the game' },
      {
        type: 'paragraph',
        text: 'startGame() of @periberri/testing loads your scenes and starts the game. Time passes only when you tell it to, so a test gives the same result every time.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/walk.test.ts',
        code: `import { expect, test } from 'vitest';
import { Transform } from '@periberri/core';
import { startGame } from '@periberri/testing';
import game from './main.ts';

test('the hero walks to the right', () => {
  const { store, input, wait, findEntity } = startGame(game, {
    projectDir: new URL('../', import.meta.url),
  });
  const readX = () => store.table(Transform).get(findEntity('hero'))!.x;
  const start = readX();

  input.setKey('KeyD', true);
  wait(0.5);
  expect(readX()).toBeGreaterThan(start);
});`,
      },
      {
        type: 'table',
        headers: ['Method', 'What it does'],
        rows: [
          ['frame(count)', 'Runs one frame, or as many as you say'],
          ['wait(seconds)', 'Runs frames until that much game time has passed'],
          ['waitUntil(done)', 'Runs frames until done() returns true, and fails after 10 seconds of game time'],
          ['press(key)', 'Presses and releases a key, or a combination such as [ControlLeft, KeyS]'],
          ['input.setKey(key, true)', 'Holds a key down'],
          ['gamepad.press(button)', 'Presses a gamepad button, such as A or LB'],
          ['gamepad.setStick(stick, x, y)', 'Tilts a stick and keeps it there'],
        ],
      },
      { type: 'heading', level: 2, id: 'click-the-ui', text: 'Clicking the UI' },
      {
        type: 'paragraph',
        text: 'screen finds what the player can see. It leaves out elements that are transparent, scrolled away or outside of the window. click() fails when something else covers the element.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/menu.test.ts',
        code: `import { expect, test } from 'vitest';
import { startGame } from '@periberri/testing';
import game from './main.ts';

test('the settings open and close', () => {
  const { screen, click } = startGame(game, { projectDir: new URL('../', import.meta.url) });

  click(screen.getByText('Settings'));
  expect(screen.getById('sound-off').disabled).toBe(true);
  click(screen.getByText('Close'));
  expect(screen.queryByText('Sound')).toBeNull();
});`,
      },
      {
        type: 'paragraph',
        text: 'An element stays as it was when you found it. Find it again after the screen has changed.',
      },
      { type: 'heading', level: 2, id: 'one-start', text: 'A game starts only once' },
      {
        type: 'paragraph',
        text: 'main.ts always exports the same game, so a second startGame() in the same file fails. Share the driver between the tests of a file, or make a new game with defineGame() in each test.',
      },
      { type: 'heading', level: 2, id: 'test-limits', text: 'What tests do not cover' },
      {
        type: 'list',
        items: [
          {
            lead: 'Pictures',
            text: 'The GPU of a test records commands and draws nothing.',
          },
          {
            lead: 'Packs',
            text: 'Tests build no .pak files. Hand the bytes to hal.storage.registerPak() if the code under test reads them.',
          },
          {
            lead: 'The theme',
            text: 'content/main/ui/theme.yaml is not applied.',
          },
          {
            lead: 'Panels in a 3D scene',
            text: 'screen does not see a GuiPanel3D, or text drawn with GpuCanvas.',
          },
        ],
      },
    ],
  },

  // 19. exporting
  {
    slug: 'exporting',
    part: 'guide',
    group: 'Shipping',
    order: 19,
    title: 'Exporting & Platform Support',
    shortTitle: 'Exporting & Platforms',
    summary:
      'Which platforms you can build for, how to pack assets, and how VRM licenses are checked.',
    blocks: [
      { type: 'heading', level: 2, id: 'build-targets', text: 'Building for each platform' },
      {
        type: 'paragraph',
        text: 'Build from the Release tab in PeriBerri Studio, or from the command line. Perry compiles your game and the engine ahead of time into one executable, and the game draws with wgpu. Each system builds for itself, and a Mac also builds for iOS.',
      },
      {
        type: 'table',
        headers: ['Target', 'Status', 'Graphics backend'],
        rows: [
          ['macOS', 'Builds a signed .app', 'Metal via wgpu'],
          ['Windows', 'Builds an .exe, run in Wine only so far', 'DirectX 12 or Vulkan via wgpu'],
          ['Linux', 'Run on arm64 under X11', 'Vulkan via wgpu'],
          ['iOS', 'Builds an unsigned .app, tried in the simulator only', 'Metal via wgpu'],
          ['Android', 'Not available yet', 'Vulkan via wgpu (planned)'],
        ],
      },
      {
        type: 'paragraph',
        text: 'A native build starts from the same entryScript as the browser. It needs a game that draws only through hal.gpu, so a project that imports @periberri/hal/web is refused. Interfaces made with @periberri/gui work in both.',
      },
      {
        type: 'paragraph',
        text: 'Native games do not receive gamepad input. Touches reach them on iOS only.',
      },
      {
        type: 'paragraph',
        text: 'For the web, make your own build and host the files. The Urban Deathmatch example has a script that bundles it into a dist/web folder.',
      },
      { type: 'heading', level: 2, id: 'build-tools', text: 'What your machine needs' },
      {
        type: 'list',
        items: [
          {
            lead: 'macOS',
            text: 'Apple’s Command Line Tools. xcode-select --install installs them.',
          },
          {
            lead: 'Windows',
            text: 'Visual Studio or its Build Tools, with the workload for desktop development with C++.',
          },
          {
            lead: 'Linux',
            text: 'Studio run from source, Clang 15 or later with libclang, gcc and g++, pkg-config, git, the ALSA headers, Rust and the Perry CLI.',
          },
          {
            lead: 'iOS',
            text: 'A Mac with Xcode and Rust, and Studio run from source. Sign the .app with your own certificate before you install it on a device.',
          },
        ],
      },
      { type: 'heading', level: 2, id: 'packing-assets', text: 'Packing assets' },
      {
        type: 'paragraph',
        text: 'buildProject() compiles .pbtalk scripts and translations and packs them into .pak files together with any bytes you give it. It does not convert images, models, fonts or audio. Games do not read .pak files on their own, apart from fonts; load them in your code with AssetManager. The Release tab and the build command pack the whole project folder for you. Call buildProject() only if you make a tool of your own.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'tools/build.ts',
        code: `import { buildProject } from '@periberri/builder';

const built = buildProject({
  manifest: {
    name: 'harbor-courtyard',
    defaultLocale: 'en',
    locales: ['en', 'ja'],
    entryScene: 'content/main/scenes/title.scene.yaml',
    encryptionKey: process.env.PERIBERRI_PAK_KEY,
  },
  pbtalkFiles: [{ path: 'content/main/scenarios/harbor_intro.pbtalk', source: pbtalkSource }],
  localeFiles: [
    { path: 'content/main/locales/en.ftl', locale: 'en', source: enFtl },
    { path: 'content/main/locales/ja.ftl', locale: 'ja', source: jaFtl },
  ],
});

if (!built.ok) {
  throw new Error(built.diagnostics.map((d) => d.message).join('\\n'));
}`,
      },
      {
        type: 'paragraph',
        text: 'Set encryptionKey to encrypt the packs. A release built with Studio opens its encrypted packs without any change to your code. The key ships with the game, so this discourages casual copying but cannot prevent it. Files marked with a locale go into lang-<locale>.pak along with that language’s text.',
      },
      { type: 'heading', level: 2, id: 'asset-packing-and-vrm', text: 'VRM license checks' },
      {
        type: 'paragraph',
        text: 'buildProject() reads the license inside each VRM model. In a release build, a model that forbids redistribution is left out and the result has ok: false. Commercial use is checked only if you turn on requireCommercial in vrmPolicy.',
      },
      { type: 'heading', level: 2, id: 'steamworks-integration', text: 'Steam' },
      {
        type: 'paragraph',
        text: 'Steam features do not work in exported games yet. @periberri/platform defines the interface for achievements, cloud saves and the overlay, but nothing connects it to the Steamworks SDK.',
      },
    ],
  },

  // 20. build-automation
  {
    slug: 'build-automation',
    part: 'guide',
    group: 'Shipping',
    order: 20,
    title: 'Command Line & CI Builds',
    shortTitle: 'Command Line & CI Builds',
    summary:
      'Build your game without opening Studio, keep the settings in periberri.yaml, and reuse work between CI runs.',
    blocks: [
      { type: 'heading', level: 2, id: 'build-command', text: 'The build command' },
      {
        type: 'paragraph',
        text: 'PeriBerri Studio builds a game from the command line. It runs the pipeline, packs the assets, compiles the game and writes it to dist/<platform>/. It exits with an error when any of these fails.',
      },
      {
        type: 'code',
        language: 'bash',
        filename: 'Terminal (macOS)',
        code: `$ "/Applications/PeriBerri Studio.app/Contents/MacOS/periberri-studio" build path/to/game --mode release`,
      },
      {
        type: 'table',
        headers: ['Option', 'Meaning'],
        rows: [
          ['--mode release', 'The default. Encrypts the packs if you turned that on, and stops on VRM models that forbid redistribution'],
          ['--mode dev', 'For testing. Packs are not encrypted, and debug symbols are kept'],
          ['--target <platform>', 'Builds for macos, windows, linux, ios or ios-simulator only. Without it, the command builds every platform that targets enables and this machine can build'],
        ],
      },
      { type: 'heading', level: 2, id: 'build-settings', text: 'Settings in periberri.yaml' },
      {
        type: 'paragraph',
        text: 'Everything else comes from periberri.yaml. The Release tab reads and writes the same settings.',
      },
      {
        type: 'code',
        language: 'text',
        filename: 'periberri.yaml',
        code: `name: Harbor Courtyard
version: 1.0.0
bundle:
  identifier: com.example.harbor-courtyard
  icon: content/main/assets/images/icon.png
  macosSignIdentity: "-"
display:
  mobile:
    orientation: landscape
  desktop:
    aspectRatio: "16:9"
    letterboxColor: "#101820"
    titleBar: immersive
targets:
  macos: true
  windows: true
packaging:
  nativeMode: embedded
encryption:
  enabled: true
build:
  cacheDir: .periberri/cache`,
      },
      {
        type: 'list',
        items: [
          {
            lead: 'bundle',
            text: 'The ID, the icon and the signing identity of the app. A dash gives an ad-hoc signature, without a certificate from Apple.',
          },
          {
            lead: 'display.mobile.orientation',
            text: 'portrait or landscape locks how a phone or a tablet may be turned, and any leaves it free. A browser can lock it in fullscreen only, and Safari on iOS not at all. The page then shows a picture that asks the player to turn the device.',
          },
          {
            lead: 'display.desktop',
            text: 'aspectRatio keeps the shape of the game in a window or on a screen of another shape, with bars of letterboxColor beside it. hal.window, hal.gpu and the pointer leave out the bars. Without aspectRatio the game fills the window, as it always does on phones and tablets. Native desktop games draw their own title bar. titleBar: immersive puts it over the picture, with a blur that grows to the top edge, and hides it while the pointer is locked. titleBar: reserved keeps the top of the window free for it, in the color at the top of the game.',
          },
          {
            lead: 'packaging.nativeMode',
            text: 'embedded puts the packs into the executable on macOS and Linux. external-mmap puts them beside it. Windows and iOS builds never embed them.',
          },
          {
            lead: 'encryption.enabled',
            text: 'Encrypts the packs of a release. The key comes from the PERIBERRI_PAK_KEY environment variable, and the build stops without it.',
          },
        ],
      },
      {
        type: 'callout',
        tone: 'caution',
        title: 'Keep the key out of the repository',
        text: 'The Release tab writes a key to encryption.keyHex in periberri.yaml when you turn encryption on. The build command ignores that value. Remove it before you commit, and store the key as a secret of your CI.',
      },
      { type: 'heading', level: 2, id: 'build-cache', text: 'Reusing work' },
      {
        type: 'paragraph',
        text: 'build.cacheDir keeps compiled objects and the outputs of the pipeline. Save that folder at the end of a CI run and restore it before the next one. It has to be inside .periberri/ or outside of the project.',
      },
      {
        type: 'paragraph',
        text: 'Compiled objects are found again only when the project is at the same path as before. On GitHub Actions it is. Old objects are not removed, so change the key of the cache when it grows too large.',
      },
      { type: 'heading', level: 2, id: 'github-actions', text: 'GitHub Actions' },
      {
        type: 'paragraph',
        text: 'These are the steps of a job on a macOS runner that has PeriBerri Studio in /Applications. There is no public download of Studio yet, so you have to build the app yourself and put it there.',
      },
      {
        type: 'code',
        language: 'text',
        filename: '.github/workflows/build.yml',
        code: `steps:
  - uses: actions/checkout@v7
  - uses: actions/cache@v6
    with:
      path: .periberri/cache
      key: periberri-\${{ runner.os }}-\${{ github.sha }}
      restore-keys: periberri-\${{ runner.os }}-
  - run: |
      "/Applications/PeriBerri Studio.app/Contents/MacOS/periberri-studio" build . --mode release
    env:
      PERIBERRI_PAK_KEY: \${{ secrets.PERIBERRI_PAK_KEY }}`,
      },
      {
        type: 'paragraph',
        text: 'On Windows, PowerShell does not wait for Studio. Start it with Start-Process -Wait -PassThru and check ExitCode. The command has not been tried on Windows or on a GitHub runner yet.',
      },
    ],
  },

  // =========================================================================
  // PART 2 — ENGINE INTERNALS
  // =========================================================================

  // 21. internals-architecture
  {
    slug: 'internals-architecture',
    part: 'internals',
    group: 'Internals',
    order: 21,
    title: 'World Store & Memory Layout',
    shortTitle: 'World Store & Memory Layout',
    summary:
      'How Resource and Table store data, what lifetime and sync mean, and how scene memory and saves work.',
    blocks: [
      { type: 'heading', level: 2, id: 'world-store-layout', text: 'Resource and Table typed-array layout' },
      {
        type: 'paragraph',
        text: 'Engine state is stored in two schema primitives inside WorldStore: Resource<T> for singleton records and Table<T> for entity-keyed rows. Rather than allocating one JavaScript object per entity, each numeric Table field is one typed array (Float32Array, Int32Array, Uint32Array, or Uint8Array). String fields are ordinary string arrays.',
      },
      {
        type: 'code',
        language: 'ts',
        filename: 'src/state.ts',
        code: `import { defineResource, defineTable, t } from '@periberri/core';

export const MatchClock = defineResource('MatchClock', {
  paused: t.bool(false),
  remainingSec: t.f32(180),
}, {
  lifetime: 'session',
  sync: 'replicated',
});

export const Health = defineTable('Health', {
  current: t.f32(100),
  max: t.f32(100),
}, {
  lifetime: 'scene',
  sync: 'replicated',
});`,
      },
      {
        type: 'paragraph',
        text: 'You can read and write the columns directly. After writing to a column yourself, call markChanged(). Each table’s changedTick holds the store tick of its last change, and the UI hooks use it to decide when to update.',
      },
      { type: 'heading', level: 2, id: 'lifetime-and-sync', text: 'Lifetime and sync policies' },
      {
        type: 'paragraph',
        text: 'Each Resource and Table declares a lifetime scope and a sync mode. Saving, unloading and replication all follow these two settings.',
      },
      {
        type: 'table',
        headers: ['lifetime', 'Scope', 'Saving and unloading'],
        rows: [
          ['ephemeral', 'Temporary values', 'Cleared when the scene is unloaded'],
          ['scene', 'Active level or room', 'Cleared when the scene is unloaded'],
          ['session', 'Current playthrough', 'Saved with saveLifetime("session"), for example inventory and story flags'],
          ['profile', 'User-wide across save slots', 'Saved with saveLifetime("profile"), for example read lines and the gallery'],
        ],
      },
      { type: 'heading', level: 2, id: 'scene-arena-and-psav', text: 'Scene memory and saves' },
      {
        type: 'list',
        items: [
          {
            lead: 'Allocation',
            text: 'A table takes no memory until its first row is inserted.',
          },
          {
            lead: 'SceneArena',
            text: 'Numeric columns of scene tables come from shared ArrayBuffer pages. Unloading a scene resets the pages so the next scene can reuse them.',
          },
          {
            lead: 'Saves',
            text: 'saveLifetime() returns bytes with a version and a CRC32 checksum, and loadLifetime() checks them. You choose where to store them. hibernateScene() does the same for a scene you will come back to.',
          },
        ],
      },
    ],
  },

  // 22. internals-pak-format
  {
    slug: 'internals-pak-format',
    part: 'internals',
    group: 'Internals',
    order: 22,
    title: 'Asset Archives (.pak)',
    shortTitle: 'Asset Archives (.pak)',
    summary:
      'Binary layout of PLPK v1 .pak archives, 64-bit AssetId hashing, 16-byte payload alignment, and ChaCha20 stream encryption.',
    blocks: [
      { type: 'heading', level: 2, id: 'pak-container', text: 'PLPK v1 container layout' },
      {
        type: 'paragraph',
        text: 'A .pak file holds a directory and the payloads. buildPak() in @periberri/asset writes it and AssetManager reads it. Payload bytes are stored as given, apart from encryption. The Rust crate periberri-fs uses a different header and cannot read these files.',
      },
      {
        type: 'table',
        headers: ['Section', 'Size / Alignment', 'Layout'],
        rows: [
          ['Header', '16 bytes', 'Magic 0x4B504C50 ("PLPK"), version (uint16), flags (uint16), entryCount (uint32), reserved'],
          ['Directory Entry', '32 bytes each', '64-bit AssetId hash, offset, size, kind, flags. File names are not stored'],
          ['Payload Data', '16-byte aligned', 'The bytes of each asset'],
        ],
      },
      { type: 'heading', level: 2, id: 'pak-encryption', text: 'Encryption' },
      {
        type: 'paragraph',
        text: 'When encryption is enabled, both the directory table and each entry payload are encrypted with RFC 8439 ChaCha20 using a 32-byte key and a nonce derived from that key for each entry. Nonces repeat if you rebuild with the same key, so use a new key for each release. There is no integrity check.',
      },
      { type: 'heading', level: 2, id: 'pak-locales', text: 'Language packs' },
      {
        type: 'paragraph',
        text: 'AssetManager keeps language packs apart from the rest. setActiveLocale() switches which one is read, and assets missing from it come from the other packs.',
      },
    ],
  },

  // 23. internals-dialogue-vm
  {
    slug: 'internals-dialogue-vm',
    part: 'internals',
    group: 'Internals',
    order: 23,
    title: 'Dialogue Bytecode (.pbc)',
    shortTitle: 'Dialogue Bytecode (.pbc)',
    summary:
      'How .pbtalk scripts become bytecode, what the main instructions do, and how skipping and saving work.',
    blocks: [
      { type: 'heading', level: 2, id: 'pbc-overview', text: 'From .pbtalk source to .pbc bytecode' },
      {
        type: 'paragraph',
        text: '@periberri/dialogue compiles a .pbtalk file with compilePbtalk() into a .pbc program and a separate table of strings, so a translation replaces only the strings. DialogueRunner runs the program. It can run several channels at once, such as a conversation and a radio call. Inline tags are parsed when each line is shown.',
      },
      { type: 'heading', level: 2, id: 'pbc-opcodes', text: 'Core bytecode instructions' },
      {
        type: 'list',
        items: [
          {
            lead: 'Say',
            text: 'Shows a line on the channel and waits for the player to advance, or for auto mode to do it.',
          },
          {
            lead: 'ChoiceBegin / ChoiceOption / ChoiceWait',
            text: 'Collects the options, waits for a choice, and jumps to the chosen branch.',
          },
          {
            lead: 'CallLocalProc / CallHostProc',
            text: 'Runs an @proc defined in the script, or calls the TypeScript function with that name in hostProcs.',
          },
          {
            lead: 'TransitionBegin / Directive',
            text: 'Changes the stage. With a duration, the runner waits that long and then applies the final state; it does not compute the steps in between.',
          },
        ],
      },
      { type: 'heading', level: 2, id: 'skip-and-save', text: 'Skipping and saving' },
      {
        type: 'paragraph',
        text: 'Skipping runs many instructions in one step and applies final states at once. It stops at a choice, and read-skip also stops at a line the player has not seen. serialize() saves the position, including any @proc being run. Restore it with the same .pbc file.',
      },
    ],
  },

  // 24. internals-render-graph
  {
    slug: 'internals-render-graph',
    part: 'internals',
    group: 'Internals',
    order: 24,
    title: 'Render Graph',
    shortTitle: 'Render Graph',
    summary:
      'The passes in RenderGraph and what each one draws.',
    blocks: [
      { type: 'heading', level: 2, id: 'render-graph', text: 'Passes' },
      {
        type: 'paragraph',
        text: 'RenderGraph runs the same WGSL shaders through WebGPU in the browser and through wgpu in native builds. Scene3DRenderer has a RenderGraph of its own with a single pass, Scene3DPass.',
      },
      {
        type: 'table',
        headers: ['Pass', 'Responsibility'],
        rows: [
          ['SpriteBatchPass / TilemapPass / NineSlicePass', 'Draw sprites, tile layers and stretchable panels'],
          ['MsdfTextPass', 'Draws text laid out by layoutText(), from an MSDF font atlas you supply'],
          ['TransitionPostPass', 'Wipes and fades between two images, plus color effects and blur'],
          ['Scene3DPass', 'Draws the scene given to Scene3DRenderer'],
          ['Mesh3DPass', 'Draws level boxes, terrain and glass'],
          ['SkinnedMeshPass', 'Draws many animated characters at once, reading bone and morph data from storage buffers'],
          ['HybridAoPass', 'Adds baked ambient occlusion and soft darkening near characters and moving boxes'],
        ],
      },
      { type: 'heading', level: 2, id: 'visibility-lists', text: 'Visibility per view' },
      {
        type: 'paragraph',
        text: 'SkinnedMeshPass keeps a separate list of visible characters for the main, mirror and shadow views, and uploads bone data once for all of them. The engine does not provide a mirror camera or a shadow map itself.',
      },
    ],
  },

  // 25. internals-platform-hal
  {
    slug: 'internals-platform-hal',
    part: 'internals',
    group: 'Internals',
    order: 25,
    title: 'Platform HAL',
    shortTitle: 'Platform HAL',
    summary:
      'The seven interfaces between the engine and the platform, and what stands behind each one.',
    blocks: [
      { type: 'heading', level: 2, id: 'platform-hal', text: 'The seven Platform HAL interfaces' },
      {
        type: 'paragraph',
        text: '@periberri/hal separates the engine from the platform. In native builds, the implementations come from Rust crates under native/.',
      },
      {
        type: 'table',
        headers: ['Interface', 'In the browser', 'In native builds'],
        rows: [
          ['GpuDevice', 'WebGPU', 'wgpu, through periberri-wgpu'],
          ['WindowSurface', 'A canvas and requestAnimationFrame', 'winit, through periberri-wgpu'],
          ['InputDevice', 'DOM events, pointer lock, touch and the Gamepad API', 'Keyboard and mouse, and touch on iOS, through periberri-wgpu'],
          ['AudioSink', 'Web Audio API', 'CoreAudio or WASAPI, through periberri-audio'],
          ['WorkerPool', 'Runs on the calling thread', 'Runs on the calling thread'],
          ['NetTransport', 'fetch, WebSocket, WebRTC, and BroadcastChannel between tabs', 'fetch and WebSocket, through periberri-fetch'],
          ['AssetStorage', 'fetch and IndexedDB', 'Files on disk'],
        ],
      },
      {
        type: 'paragraph',
        text: 'periberri-gui computes the layout and draws the text of the UI in native builds. The crates periberri-net, periberri-steam and periberri-fs are not connected to games. When createNativeHal() gets no native bindings, as in tests, it uses stand-ins that open no window.',
      },
      { type: 'heading', level: 2, id: 'worker-protocol', text: 'WorkerPool' },
      {
        type: 'paragraph',
        text: 'A WorkerPool passes ArrayBuffers back and forth instead of sharing objects, with up to two jobs in flight. The default InlineWorkerPool does the work on the calling thread. WebWorkerPool sends it to a Web Worker, but you have to create it yourself and supply the worker script. For work of your own, start a worker as Portable Code & Workers shows. That also works in native builds.',
      },
    ],
  },
];

export interface DocGroupBucket {
  readonly part: DocPart;
  readonly group: string;
  readonly chapters: readonly DocChapter[];
}

export const DOC_GROUPS: readonly DocGroupBucket[] = (() => {
  const map = new Map<string, DocGroupBucket & { chapters: DocChapter[] }>();
  for (const ch of DOC_CHAPTERS) {
    const key = `${ch.part}:${ch.group}`;
    const existing = map.get(key);
    if (existing) {
      existing.chapters.push(ch);
    } else {
      map.set(key, { part: ch.part, group: ch.group, chapters: [ch] });
    }
  }
  return Array.from(map.values());
})();

export function getDocChapter(slug: string): DocChapter | undefined {
  return DOC_CHAPTERS.find((c) => c.slug === slug);
}

export function extractChapterHeadings(
  chapter: DocChapter,
): readonly { readonly id: string; readonly text: string; readonly level: 2 | 3 }[] {
  const result: { id: string; text: string; level: 2 | 3 }[] = [];
  for (const block of chapter.blocks) {
    if (block.type === 'heading') {
      result.push({ id: block.id, text: block.text, level: block.level });
    }
  }
  return result;
}

function chapterSearchableText(chapter: DocChapter): string {
  const parts: string[] = [
    chapter.slug,
    chapter.part,
    chapter.group,
    chapter.title,
    chapter.shortTitle,
    chapter.summary,
  ];
  for (const b of chapter.blocks) {
    switch (b.type) {
      case 'heading':
      case 'paragraph':
        parts.push(b.text);
        break;
      case 'callout':
        parts.push(b.title, b.text);
        break;
      case 'code':
        if (b.filename) parts.push(b.filename);
        parts.push(b.code);
        break;
      case 'table':
        parts.push(...b.headers);
        for (const r of b.rows) parts.push(...r);
        break;
      case 'list':
        for (const item of b.items) {
          if (item.lead) parts.push(item.lead);
          parts.push(item.text);
        }
        break;
    }
  }
  return parts.join('\n');
}

export function searchDocs(query: string): readonly DocSearchResult[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return DOC_CHAPTERS.map((c) => ({
      slug: c.slug,
      title: c.shortTitle,
      group: c.group,
      part: c.part,
      matchedSnippet: c.summary,
    }));
  }

  const results: DocSearchResult[] = [];
  for (const chapter of DOC_CHAPTERS) {
    const haystack = chapterSearchableText(chapter);
    const lower = haystack.toLowerCase();
    const idx = lower.indexOf(q);
    if (idx === -1) continue;

    const start = Math.max(0, idx - 24);
    const end = Math.min(haystack.length, idx + q.length + 56);
    const rawSnippet = haystack.slice(start, end).replace(/\s+/g, ' ').trim();
    const snippet = `${start > 0 ? '…' : ''}${rawSnippet}${end < haystack.length ? '…' : ''}`;

    results.push({
      slug: chapter.slug,
      title: chapter.shortTitle,
      group: chapter.group,
      part: chapter.part,
      matchedSnippet: snippet,
    });
  }
  return results;
}

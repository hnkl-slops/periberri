# `@periberri/core`

Game state and the code that steps it. It holds the `WorldStore`, scenes and prefabs, scene memory (`SceneArena`), `Transform`/`Hierarchy`, `defineBehavior`, `ProcedureRegistry`, `ActionMapStack`, the `BoxIndex` spatial hash, math helpers, a seeded PRNG, and `FixedLoop` / `defineGame`.

## Architecture

- **Unified World Store (`WorldStore`)**: Holds `Resource<S>` values and column-based `Table<S>` rows. Numeric columns are typed arrays and `str` columns are `string[]`. There are no `Proxy` objects: each table records the store tick of its last change in `changedTick`.
- **Orthogonal `lifetime` × `sync` policies**:
  - `'ephemeral' | 'scene'` tables allocate nothing until the first `reserve()` / `insert()`, then take numeric columns from `SceneArena`. `unloadScene()` clears them and resets the arena. It does not despawn entities.
  - `hibernateScene()` / `wakeScene()` freezes `'scene'` state into compact bytes via `@periberri/net` and releases SoA buffers.
  - `saveLifetime('session' | 'profile')` / `loadLifetime()` produces and reads `.psav` bytes with a CRC32 check. Writing them to disk is up to the caller. Fields are matched by name; a field whose type changed goes back to its default, and a table the loading store has not touched yet is skipped. Rows keep their entity ids, except that an entity with rows of that lifetime alone gets a new id when its own is taken, such as by an entity of the open scene.
  - `fork()` spins up an isolated sandbox `WorldStore` sharing `'profile'` read-only (or cloned) for Novel scene replay.
- **Data-oriented Behaviors (`defineBehavior`)**: `state` becomes a table that can be saved, `scratch` becomes a private `'ephemeral'` table, and `use` declares the other tables a behavior needs. `state` can also be a table made with `defineTable`, and the behavior then goes by its name. `onEach(self, dt)` reuses one cursor object for every row. `defineGame` ticks the behaviors it is given in their order; without it, call `Behavior.tick(store, dt)` yourself.
- **Row accessors**: `bindRow(store, table, entity)` and `bindResource(store, resource)` return an object whose fields read and write the store. `rowClass(table)` makes a class to extend with methods. They throw when the row is gone.
- **Hierarchy**: `Hierarchy` rows are sorted by depth, and `propagateTransforms(store)` computes world matrices in one pass. `socketId` is stored but does not affect the result.

## Usage

```ts
import {
  WorldStore,
  Transform,
  defineBehavior,
  defineTable,
  propagateTransforms,
  setParent,
  t,
} from '@periberri/core';

const Velocity = defineTable('Velocity', { vx: 0, vy: 0, vz: 0 }, { lifetime: 'scene' });

const Mover = defineBehavior({
  name: 'Mover',
  use: { vel: Velocity },
  state: { speed: t.range(0, 20, 5) },
  scratch: { elapsed: 0 },
  onEach(self, dt) {
    self.scratch.elapsed += dt;
    self.transform.x += self.vel.vx * self.speed * dt;
  },
});

const store = new WorldStore();
const e = store.spawn();
Mover.attach(store, e, { speed: 3 }, { autoAttachRequired: true });
store.table(Velocity).set(e, { vx: 1 });
Mover.tick(store, 1 / 60);
propagateTransforms(store);
```

## Scenes

A `.scene.yaml` file holds a `SceneDefinition`: an `id`, and `entities` with `name`, `parent`, `prefab`, `transform`, `components` and `behaviors`. A `.prefab.yaml` file holds a `PrefabDef`, which entities name in `prefab`. Rotations are in radians.

The runner reads every scene and prefab file of the project and hands them to the game, which opens `entryScene` before `onInit`. `app.openScene(id)` changes to another scene.

`app.editScene(definition)` takes an edited version of a loaded scene, as Studio's preview does while you edit. Only the values that differ are written to the open scene, so what the game has moved stays where it is. A game that builds something else from its scene does so again in `onSceneEdit`.

- `mountScene()` throws, before it spawns anything, when a scene names a component, behavior, prefab, field or parent that does not exist, or holds a value of the wrong type. `validateSceneConstraints()` lists the same errors without mounting.
- An entity or UI layer with `"enabled": false` is left out, with everything under it.
- `decodeScene()` reads a file that may be broken, for editors: it drops what it cannot use and reports it.
- The UI layers in `ui` are handed over in `MountedScene.ui`. `SceneUi` of `@periberri/gui` draws them.

## Starting a game

A project's `entryScript` exports a game made with `defineGame`. Whoever runs it, such as Studio's preview, a web build or a native build, creates the HAL and calls `run(hal)`.

```ts
import { defineGame } from '@periberri/core';

export default defineGame({
  title: 'My Game',
  tables: [Velocity],
  behaviors: [Mover],
  onInit(app) {},
  onFixedTick(app, dt) {},
  onRender(app, alpha, frameDt) {},
});
```

- `tables` and `behaviors` are what the scenes of the game may use.
- The game draws through `app.hal.gpu`, which is the same in browsers and native windows. `GpuCanvas` of `@periberri/gui` puts a canvas on top of it.
- `resources` are what a save fills before the game has used them.
- `app.requestLocale(locale)` tells the game which language to show, and calls its `onLocaleChange`. Studio does so for the preview language of its View menu.
- `app.locales` holds the languages of `periberri.yaml`, the default one first. Runners hand them over with `app.setLocales`.
- While `app.paused` is true, `run` calls `onRender` with a `frameDt` of `0` and runs no fixed ticks. `app.stepFrame(app.loop.fixedDt, hal)` moves on by one tick.

## Performance traces

A trace shows when each part of a frame ran, on a row for each thread. Record one in a game started with Run Native:

1. Press F12 and click **Record trace**. F12 hides the devtools again, so that their drawing is not part of the frames.
2. Press F12 and click **Stop**. The Trace tab opens at the slowest frame. The wheel zooms, a drag moves, and a click on a span compares it with the others of its name.

The trace is also saved in `.periberri/traces/`. <https://ui.perfetto.dev> and `chrome://tracing` open the file.

The engine records the frame, the fixed ticks, each behavior, the 3D renderer, the GUI, the audio and the calls to the GPU. A game adds spans of its own:

```ts
import { beginSpan, endSpan, registerSpan } from '@periberri/core';

const PATHS_SPAN = registerSpan('find paths');

function findPaths() {
  beginSpan(PATHS_SPAN);
  // ...
  endSpan(PATHS_SPAN);
}
```

- Call `endSpan` on every way out of the function, and do not `await` in between.
- A worker imported with `?worker&inline` gets a row of its own, with its `onmessage` calls and its own spans.
- The newest 262,144 spans of each thread are kept.
- The spans show the time on the CPU. What the GPU does after a submit is not in the trace.

## Sticks and buttons on the screen

`ActionMapStack.touch` follows the fingers on sticks and buttons that stand in for keys, mouse buttons or a gamepad, so the bindings stay as they are.
`touch.set()` places them. They show from the first touch until a key is pressed.

They have no look of their own. The game draws `touch.states`, for example with `useTouchControls()` of `@periberri/gui`. `examples/06-meme-quest` does so.

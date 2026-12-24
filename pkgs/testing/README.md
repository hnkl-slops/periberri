# `@periberri/testing`

Runs a game in a test, without a window. The tests of the examples use it.

It reads the project with `node:fs`, so only tests can import it, not the game itself.

## Usage

```ts
import { expect, test } from 'vitest';
import { Transform } from '@periberri/core';
import { startGame } from '@periberri/testing';
import game from './main.ts';

test('the hero walks to the right', () => {
  const { store, input, wait, findEntity } = startGame(game, { projectDir: new URL('../', import.meta.url) });
  const readX = () => store.table(Transform).get(findEntity('hero'))!.x;
  const start = readX();
  input.setKey('KeyD', true);
  wait(0.5);
  expect(readX()).toBeGreaterThan(start);
});
```

`projectDir` is the folder of `periberri.yaml`.

## The screen and the mouse

`screen` finds what the GUI shows, and the driver clicks it:

```ts
const { screen, click, waitUntil } = startGame(game, { projectDir: new URL('../', import.meta.url) });

click(screen.getByText('Settings'));
expect(screen.getById('sound-off').disabled).toBe(true);
click(screen.getByText('Close'));
click(screen.getByText('New Game'));
waitUntil(() => screen.queryByText('Chapter 1') !== null);
```

- `getByText` and `getById` throw when there is no such element, or more than one. The error lists the texts on the screen. `queryByText` and `queryById` give `null` when there is none. `getAllByText` gives every match, and `listTexts` every text. A string has to be the whole text of an element, and a regular expression a part of it.
- Only what the player can see is found. That leaves out what is transparent, scrolled away, or outside of the window.
- `click`, `hover`, `drag` and `scroll` move the mouse of the `HeadlessInputDevice`, so the input code of the game runs too. They take an element, or a point of the window such as `{ x: 100, y: 40 }`.
- `click`, `drag` and `scroll` throw when another element lies in front of the one they are given.
- An element is what it was when it was found. Find it again after the screen has changed.

Texts and assets load in promises, which `waitUntil` does not let finish. Wait for them with `vi.waitFor`:

```ts
await vi.waitFor(() => {
  frame();
  screen.getByText('New Game');
});
```

`screen` takes the GUI to fill the window. It does not see a GUI on a panel in a 3D scene, nor text that a game draws by itself with `GpuCanvas` or `Surface`.

A game starts only once, and `main.ts` always exports the same one. Share its driver between the tests of a file, or make the game with `defineGame()` in each test. `vi.resetModules()` followed by `await import('./main.ts')` also gives a new one. Import `@periberri/testing` in the same way after it, or `screen` stays empty.

## Keys and gamepads

```ts
press('Space');
press(['ControlLeft', 'KeyS']);
input.setKey('KeyD', true); // stays down

gamepad.press('A');
gamepad.press(['LB', 'A']);
gamepad.setButton('RT', true); // stays down
gamepad.setStick('left', 1, 0); // stays tilted to the right
```

The buttons are named by their place on an Xbox controller, and are those of the standard layout: `A` is what a `gamepadButton` binding calls 0. A positive `y` tilts a stick down. For a second gamepad, call `input.setGamepads()` with both.

## API

- **`startGame(game, options)`** loads the project, starts the game and returns a `GameDriver`. Time passes only when the driver runs frames: `frame()`, `wait()`, `waitUntil()`, `press()`, `gamepad.press()`, and the four for the mouse. `input` is the `HeadlessInputDevice`, for keys that stay down and touches.
- **`loadProject(game, projectDir)`** only hands the game its languages, scenes and prefabs, for a test that steps the game by itself.
- **`createHeadlessHal(options)`** makes the platform the game runs on. Pass one to `startGame` to choose the size of the window, to share the `storage` between two games, or to answer requests through `net`. Its saves stay in memory. A request the test does not answer fails.

## What it leaves out

- It builds no `.pak` files. A game that loads texts or assets from `hal.storage` finds only what the test puts there with `storage.registerPak()`.
- It does not apply `ui/theme.yaml`.
- The UI layers that scenes list are found by Run Tests only. With another configuration of Vitest, or after `vi.resetModules()`, pass them to `setUiComponents` of `@periberri/gui`.
- `HeadlessGpuDevice` records the commands of the game and draws no picture.

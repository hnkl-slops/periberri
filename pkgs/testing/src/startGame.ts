import { enableInspection, type EntityId, type GameApp, type WorldStore } from '@periberri/core';
import type { HeadlessInputDevice, KeyCode } from '@periberri/hal';
import { createGamepad, type GamepadDriver } from './gamepad.ts';
import { createHeadlessHal, type HeadlessHal } from './headlessHal.ts';
import { loadProject } from './loadProject.ts';
import { createScreen, requireUncovered, type Point, type Screen } from './screen.ts';

export interface StartGameOptions {
  /** The folder of `periberri.yaml`. Without it the game starts with what `loadScenes` has given it so far. */
  readonly projectDir?: string | URL;
  readonly hal?: HeadlessHal;
  /** How much time one frame takes. Default 1/60. */
  readonly frameSeconds?: number;
}

/** Plays a running game by hand. No time passes in the game but through these methods. */
export interface GameDriver {
  readonly game: GameApp;
  readonly store: WorldStore;
  readonly hal: HeadlessHal;
  readonly input: HeadlessInputDevice;
  /** Finds what the GUI of the game shows, by its text or `id`. */
  readonly screen: Screen;
  /** Presses the buttons and tilts the sticks of a gamepad. */
  readonly gamepad: GamepadDriver;
  /** Runs `count` frames, one by default. */
  frame(count?: number): void;
  /** Runs as many frames as it takes for `seconds` to pass. */
  wait(seconds: number): void;
  /** Runs frames until `done` returns true, and throws when it still has not after `maxSeconds`, 10 by default. */
  waitUntil(done: () => boolean, maxSeconds?: number): void;
  /**
   * Holds a key for one frame and lets go of it for another. The keys of a combination, as in
   * `press(['ControlLeft', 'KeyS'])`, go down in this order and up in the opposite one.
   */
  press(key: KeyCode | readonly KeyCode[]): void;
  /**
   * Clicks in the middle of an element of `screen`, or at a point of the window. The button is down for one frame and up
   * for another. Throws when another element lies in front and would take the click.
   */
  click(target: Point, button?: number): void;
  /** Moves the mouse there, and runs a frame. */
  hover(target: Point): void;
  /** Presses the left button on `from`, moves the mouse to `to` in the next frame and lets go in the one after. */
  drag(from: Point, to: Point): void;
  /** Turns the wheel over `target` for a frame. A positive `deltaY` scrolls down. */
  scroll(target: Point, deltaY: number): void;
  /** Finds an entity of the open scene by its name in the scene file. Throws when there is none. */
  findEntity(name: string): EntityId;
}

/**
 * Starts `game` without a window, and runs a first frame in which no time passes. The entry scene is open and `onInit`
 * has run when it returns.
 *
 * A game starts only once. The one a `main.ts` exports is shared by every test of a file, unless `vi.resetModules()`
 * and another `import()` make a new one. Import this package again then too, or `screen` sees nothing of the new game.
 */
export function startGame(game: GameApp, options: StartGameOptions = {}): GameDriver {
  if (game.frameCount > 0) throw new Error('The game has already started. Start each game once, and share its driver between tests.');
  const { projectDir, hal = createHeadlessHal(), frameSeconds = 1 / 60 } = options;
  const { input } = hal;
  if (projectDir !== undefined) loadProject(game, projectDir);
  enableInspection();
  let frameStartedAt = 0;
  const step = (seconds: number): void => {
    frameStartedAt = performance.now();
    game.stepFrame(seconds, hal);
    hal.audio.advance(seconds);
  };
  step(0);

  const frame = (count = 1): void => {
    for (let i = 0; i < count; i++) step(frameSeconds);
  };
  // Rounding keeps an inexact quotient, such as 0.15 / 0.05, from adding a frame.
  const countFrames = (seconds: number): number => Math.ceil(Number((seconds / frameSeconds).toFixed(6)));

  return {
    game,
    store: game.store,
    hal,
    input,
    screen: createScreen(hal.window, () => frameStartedAt),
    gamepad: createGamepad(input, frame),
    frame,
    wait(seconds) {
      frame(countFrames(seconds));
    },
    waitUntil(done, maxSeconds = 10) {
      for (let left = countFrames(maxSeconds); !done(); left--) {
        if (left <= 0) throw new Error(`Still waiting after ${maxSeconds} seconds of the game`);
        frame();
      }
    },
    press(key) {
      const codes = typeof key === 'string' ? [key] : key;
      for (const code of codes) input.setKey(code, true);
      frame();
      for (const code of codes.toReversed()) input.setKey(code, false);
      frame();
    },
    click(target, button = 0) {
      requireUncovered(target);
      input.setMousePosition(target.x, target.y);
      input.setMouseButton(button, true);
      frame();
      input.setMouseButton(button, false);
      frame();
    },
    hover({ x, y }) {
      input.setMousePosition(x, y);
      frame();
    },
    drag(from, to) {
      requireUncovered(from);
      input.setMousePosition(from.x, from.y);
      input.setMouseButton(0, true);
      frame();
      input.setMousePosition(to.x, to.y);
      input.addMouseDelta(to.x - from.x, to.y - from.y);
      frame();
      input.setMouseButton(0, false);
      frame();
    },
    scroll(target, deltaY) {
      requireUncovered(target);
      input.setMousePosition(target.x, target.y);
      input.addWheelDelta(0, deltaY);
      frame();
    },
    findEntity(name) {
      const entity = game.scene?.byName.get(name);
      if (entity === undefined) throw new Error(`No entity "${name}" in ${game.scene ? `the scene "${game.scene.sceneId}"` : 'a game without an open scene'}`);
      return entity;
    },
  };
}

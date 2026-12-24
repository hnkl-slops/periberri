import type { HeadlessInputDevice } from '@periberri/hal';

/** The buttons in the order of the standard layout of browsers, which `gamepadButton` bindings count from 0. */
const BUTTONS = [
  'A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT', 'Back', 'Start', 'LeftStick', 'RightStick',
  'DpadUp', 'DpadDown', 'DpadLeft', 'DpadRight', 'Home',
] as const;

/**
 * Name of a button by its place, as on an Xbox controller. `A` is the lowest of the four on the right, whatever a
 * controller calls it. `LeftStick` and `RightStick` are the presses of the sticks.
 */
export type GamepadButton = (typeof BUTTONS)[number];

/** The first gamepad of the game. It is connected from the first use of a method on. */
export interface GamepadDriver {
  /**
   * Holds a button for one frame and lets go of it for another. The buttons of a combination, as in
   * `press(['LB', 'A'])`, go down and up together.
   */
  press(button: GamepadButton | readonly GamepadButton[]): void;
  /** Holds a button down, or lets go of it. The game sees it in the next frame. */
  setButton(button: GamepadButton, down: boolean): void;
  /**
   * Tilts a stick, which stays there until the next call. `x` and `y` go from -1 to 1, to the right and down. The game
   * sees it in the next frame.
   */
  setStick(stick: 'left' | 'right', x: number, y: number): void;
}

export function createGamepad(input: HeadlessInputDevice, frame: () => void): GamepadDriver {
  const axes = new Float32Array(4);
  const buttons = new Uint8Array(BUTTONS.length);
  // A game may keep what it read in an earlier frame, so each change goes out as a copy.
  const update = (): void => input.setGamepads([{ index: 0, id: 'test', connected: true, axes: axes.slice(), buttons: buttons.slice() }]);
  const setButton = (button: GamepadButton, down: boolean): void => {
    buttons[BUTTONS.indexOf(button)] = down ? 1 : 0;
    update();
  };
  return {
    setButton,
    press(button) {
      const names = typeof button === 'string' ? [button] : button;
      for (const name of names) setButton(name, true);
      frame();
      for (const name of names) setButton(name, false);
      frame();
    },
    setStick(stick, x, y) {
      axes.set([x, y], stick === 'left' ? 0 : 2);
      update();
    },
  };
}

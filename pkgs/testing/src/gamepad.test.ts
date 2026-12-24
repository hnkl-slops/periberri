import { expect, it } from 'vitest';
import { defineGame } from '@periberri/core';
import { startGame } from './index.ts';

/** Starts a game that writes down what it reads from the first gamepad in each frame. */
function startRecorder() {
  const buttons: number[][] = [];
  const axes: number[][] = [];
  const game = defineGame({
    onRender: ({ hal }) => {
      const pad = hal!.input.getGamepads()[0];
      buttons.push([...(pad?.buttons ?? []).entries()].filter(([, pressed]) => pressed).map(([index]) => index));
      axes.push([...(pad?.axes ?? [])]);
    },
  });
  return { buttons, axes, driver: startGame(game) };
}

it('presses the buttons at their places in the standard layout', () => {
  const { buttons, driver } = startRecorder();
  driver.gamepad.press('A');
  driver.gamepad.press(['LB', 'DpadRight']);
  expect(buttons).toEqual([[], [0], [], [4, 15], []]);
});

it('keeps a button down and the sticks tilted until they are set again', () => {
  const { buttons, axes, driver } = startRecorder();
  driver.gamepad.setButton('RT', true);
  driver.gamepad.setStick('left', 1, 0);
  driver.gamepad.setStick('right', 0, -0.5);
  driver.gamepad.press('Start');
  driver.gamepad.setButton('RT', false);
  driver.gamepad.setStick('left', 0, 0);
  driver.frame();
  expect(buttons).toEqual([[], [7, 9], [7], []]);
  expect(axes).toEqual([[], [1, 0, 0, -0.5], [1, 0, 0, -0.5], [0, 0, 0, -0.5]]);
});

it('drives the actions that are bound to it', () => {
  const { driver } = startRecorder();
  const { actions } = driver.game;
  actions.push({
    id: 'play',
    priority: 0,
    bindings: [
      { action: 'jump', sources: [{ type: 'gamepadButton', button: 0 }] },
      { action: 'side', sources: [{ type: 'gamepadAxis', axis: 0 }] },
    ],
  });
  driver.gamepad.setStick('left', -1, 0);
  driver.gamepad.setButton('A', true);
  driver.frame();
  expect(actions.justPressed('jump')).toBe(true);
  expect(actions.axis('side')).toBe(-1);
});

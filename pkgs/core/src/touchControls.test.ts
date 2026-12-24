import { HeadlessInputDevice } from '@periberri/hal';
import { describe, expect, it, vi } from 'vitest';
import { ActionMapStack, type TouchControl } from './index.ts';

const STICK: TouchControl = {
  kind: 'stick',
  id: 'move',
  corner: 'bottomLeft',
  x: 100,
  y: 100,
  radius: 50,
  xAxis: { type: 'keyAxis', negative: 'KeyA', positive: 'KeyD' },
  yAxis: { type: 'gamepadAxis', axis: 1 },
};
const BUTTON: TouchControl = {
  kind: 'button',
  id: 'jump',
  corner: 'bottomRight',
  x: 60,
  y: 60,
  radius: 40,
  source: { type: 'key', code: 'Space' },
};
const at = (id: number, x: number, y: number) => ({ id, x, y, pressure: 1 });

/** A window of 800 by 400, so the stick is at 100, 300 and the button at 740, 340. */
function setUp() {
  const input = new HeadlessInputDevice();
  const actions = new ActionMapStack();
  actions.push({
    id: 'game',
    priority: 0,
    bindings: [
      { action: 'side', sources: [{ type: 'keyAxis', negative: 'KeyA', positive: 'KeyD' }] },
      { action: 'ahead', sources: [{ type: 'gamepadAxis', axis: 1 }] },
      { action: 'jump', sources: [{ type: 'key', code: 'Space' }] },
    ],
  });
  actions.touch.set([STICK, BUTTON]);
  const frame = (...touches: ReturnType<typeof at>[]) => {
    input.setTouches(touches);
    step();
  };
  const step = () => {
    actions.touch.update(input, 800, 400);
    actions.update(input);
    input.endFrame();
  };
  return { input, actions, frame, step };
}

describe('TouchControls', () => {
  it('shows the controls from the first touch until a key is pressed', () => {
    const { input, actions, frame, step } = setUp();
    step();
    expect(actions.touch.states).toEqual([]);
    // This finger is where the button will be, but the player could not see it yet.
    frame(at(1, 740, 340));
    expect(actions.touch.states).toMatchObject([
      { id: 'move', x: 100, y: 300, radius: 50, held: false },
      { id: 'jump', x: 740, y: 340, radius: 40, held: false },
    ]);
    expect(actions.isDown('jump')).toBe(false);
    expect(input.touchAreas).toEqual([{ x: 100, y: 300, radius: 50 }, { x: 740, y: 340, radius: 40 }]);

    input.setKey('KeyA', true);
    step();
    expect(actions.touch.states).toEqual([]);
    expect(input.touchAreas).toEqual([]);
    expect(actions.axis('side')).toBe(-1);
  });

  it('stands in for the bound sources, with a finger on each control', () => {
    const { actions, frame } = setUp();
    frame(at(1, 400, 100));
    frame();
    frame(at(2, 125, 300));
    expect([actions.axis('side'), actions.axis('ahead')]).toEqual([0.5, 0]);
    frame(at(2, 100, 100), at(3, 740, 330));
    // The finger has left the stick far behind, and still tilts it fully.
    expect([actions.axis('side'), actions.axis('ahead')]).toEqual([0, -1]);
    expect([actions.justPressed('jump'), actions.isDown('jump')]).toEqual([true, true]);
    expect(actions.touch.states).toMatchObject([{ held: true, tiltX: 0, tiltY: -1 }, { held: true }]);
    frame(at(2, 60, 270), at(3, 740, 330));
    expect([actions.axis('side'), actions.axis('ahead')].map((v) => Number(v.toFixed(2)))).toEqual([-0.8, -0.6]);
    expect(actions.justPressed('jump')).toBe(false);
    frame(at(3, 740, 330));
    expect([actions.axis('side'), actions.axis('ahead'), actions.isDown('jump')]).toEqual([0, 0, true]);
    frame();
    expect(actions.justReleased('jump')).toBe(true);
  });

  it('ignores a finger that rests near the center of a stick', () => {
    const { actions, frame } = setUp();
    frame(at(1, 400, 100));
    frame(at(2, 105, 300));
    expect(actions.axis('side')).toBe(0);
    expect(actions.touch.states[0]).toMatchObject({ held: true, tiltX: 0.1 });
  });

  it('counts a tap that is over within one frame', () => {
    const { input, actions, frame, step } = setUp();
    frame(at(1, 400, 100));
    frame();
    input.setTouches([at(2, 740, 340)]);
    input.setTouches([]);
    step();
    expect([actions.justPressed('jump'), actions.justReleased('jump')]).toEqual([true, true]);
    step();
    expect(actions.justPressed('jump')).toBe(false);
  });

  it('lets go of controls that are taken away, and reports each change once', () => {
    const { actions, frame, step } = setUp();
    frame(at(1, 400, 100));
    frame(at(2, 740, 340));
    const changed = vi.fn();
    const stop = actions.touch.onChange(changed);
    step();
    expect(changed).not.toHaveBeenCalled();
    actions.touch.set([STICK]);
    step();
    expect(changed).toHaveBeenCalledOnce();
    expect([actions.isDown('jump'), actions.touch.states.length]).toEqual([false, 1]);
    // The finger that is still down does not take hold of the button when it comes back.
    actions.touch.set([STICK, BUTTON]);
    step();
    expect(actions.isDown('jump')).toBe(false);
    stop();
  });
});

import { GpuGuiRenderer } from '@periberri/gui';
import type { HeadlessInputDevice, HeadlessWindowSurface } from '@periberri/hal';
import { createNativeHal } from '@periberri/hal/native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shrinkImage } from '../titleBarIcon.ts';
import { createGameTitleBar, titleBarInset, type GameTitleBarOptions } from './gameTitleBar.tsx';

const asF64 = (bytes: Uint8Array) => new Float64Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 8);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance'] });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Draws a title bar over a game. `state` is what the window reports, and `drawn` gets the texts of the last frame. */
function startTitleBar(options: Partial<GameTitleBarOptions> = {}) {
  const state = { width: 1280, height: 720, hovered: 0, maximized: 0, fullscreen: 0, systemHeight: 0 };
  const told: number[][] = [];
  let drawn: string[] = [];
  vi.spyOn(GpuGuiRenderer.prototype, 'submitGuiCommands').mockImplementation((commands) => {
    const read = (list: typeof commands): string[] =>
      list.flatMap((command) => (command.kind === 'text' ? [command.text] : command.kind === 'filter' ? read(command.content) : []));
    drawn = read(commands);
  });
  const overWindow = vi.fn(() => 1);
  const hal = createNativeHal({ title: 'Arena' });
  const bar = createGameTitleBar(
    hal,
    {
      periberri_window_title_bar: (out) => asF64(out).set(Object.values(state)),
      periberri_window_set_title_bar: (isShown, area) => void told.push([isShown, ...asF64(area)]),
      periberri_gpu_draw_over_window: overWindow,
    },
    { system: 'windows', isImmersive: true, icon: null, ...options },
  );
  const draw = (ms = 1000) => {
    overWindow.mockClear();
    vi.advanceTimersByTime(ms);
    bar.drawOverlay!();
    return overWindow.mock.calls.length > 0 ? drawn : null;
  };
  return { state, told, draw, hal, input: hal.input as HeadlessInputDevice, window: hal.window as HeadlessWindowSurface };
}

describe('the title bar of a game', () => {
  it('shows the title of the window, and tells the window where its buttons are', () => {
    const { draw, told, hal, state } = startTitleBar();
    expect(draw()).toEqual(['Arena']);
    expect(told).toEqual([[1, 32, 1142, 1188, 1188, 1234, 1234, 1280]]);
    hal.window.setTitle('Arena 2');
    expect(draw()).toEqual(['Arena 2']);
    expect(told).toHaveLength(1);
    state.width = 1000;
    draw();
    expect(told.at(-1)).toEqual([1, 32, 862, 908, 908, 954, 954, 1000]);
  });

  it('has the height that the system gives a title bar', () => {
    const { draw, told, state } = startTitleBar({ system: 'macos' });
    state.systemHeight = 28;
    draw();
    expect(told).toEqual([[1, 28, 0, 0, 0, 0, 0, 0]]);
  });

  it('fades away while the pointer is locked, and does nothing then', () => {
    const { draw, told, input } = startTitleBar();
    draw();
    input.requestPointerLock();
    expect(draw(80)).toEqual(['Arena']);
    expect(told.at(-1)![0]).toBe(0);
    expect(draw()).toBeNull();
    input.exitPointerLock();
    expect(draw(80)).toEqual(['Arena']);
    expect(told.at(-1)![0]).toBe(1);
  });

  it('stays while the pointer is locked when it has a space of its own, and leaves only in fullscreen', () => {
    const { draw, input, state } = startTitleBar({ isImmersive: false });
    input.requestPointerLock();
    expect(draw()).toEqual(['Arena']);
    state.fullscreen = 1;
    expect(draw(1)).toBeNull();
  });

  it('keeps the height of its row free only when it is not over the picture', () => {
    expect(titleBarInset({ system: 'macos', isImmersive: false })).toBe(32);
    expect(titleBarInset({ system: 'macos', isImmersive: true })).toBe(0);
  });
});

describe('the icon of the title bar', () => {
  it('is shrunk without the colour of transparent pixels', () => {
    const data = new Uint8Array(96 * 96 * 4);
    for (let i = 0; i < data.length; i += 8) data.set([200, 100, 0, 255, 0, 0, 255, 0], i);
    const small = shrinkImage({ width: 96, height: 96, data });
    expect([small.width, small.height]).toEqual([48, 48]);
    expect([...small.data.slice(0, 4)]).toEqual([200, 100, 0, 128]);
    expect(shrinkImage({ width: 2, height: 1, data: new Uint8Array(8).fill(9) })).toMatchObject({ width: 2, height: 1 });
  });
});

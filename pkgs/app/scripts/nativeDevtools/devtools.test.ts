import { appendFileSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineGame, defineResource, defineTable, t, WorldStore } from '@periberri/core';
import { GpuGuiRenderer } from '@periberri/gui';
import { beginSpan, endSpan, registerSpan, watchSpans, type HeadlessInputDevice, type HeadlessWindowSurface, type TraceTrack } from '@periberri/hal';
import { createNativeHal } from '@periberri/hal/native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDevtools } from './devtools.tsx';
import { FRAME_CAPACITY, FrameHistory } from './frameHistory.ts';
import { LogFile } from './logFile.ts';
import { LogHistory } from './logHistory.ts';
import { BAR_HEIGHT } from './panelState.ts';
import { formatTrace } from './traceFile.ts';
import { RecordedTrace } from './traceModel.ts';
import { ChangeWatch, listWorldParts, readField } from './worldModel.ts';

const Score = defineResource('Score', { points: t.i32(3) });
const Enemy = defineTable('Enemy', { hp: t.i32(10) });

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'periberri-devtools-'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('LogFile', () => {
  it('returns each line once, when it is complete', () => {
    const path = join(dir, 'log');
    const log = new LogFile(path);
    expect(log.readNewLines()).toEqual([]);
    writeFileSync(path, 'one\ntwo\nth');
    expect(log.readNewLines()).toEqual(['one', 'two']);
    appendFileSync(path, 'ree 日本\n');
    expect(log.readNewLines()).toEqual(['three 日本']);
    expect(log.readNewLines()).toEqual([]);
  });
});

describe('LogHistory', () => {
  it('counts a line that is written again, and the errors', () => {
    const paths = { stdout: join(dir, 'out'), stderr: join(dir, 'err') };
    const log = new LogHistory(paths);
    writeFileSync(paths.stdout, 'a\na\nb\n');
    writeFileSync(paths.stderr, 'c\n');
    log.update();
    appendFileSync(paths.stderr, 'c\n');
    log.update();
    expect(log.entries.map(({ text, count, isError }) => [text, count, isError])).toEqual([
      ['a', 2, false],
      ['b', 1, false],
      ['c', 2, true],
    ]);
    expect(log.errorCount).toBe(1);
  });
});

describe('FrameHistory', () => {
  const FRAME = registerSpan('frame');
  const OVERLAY = registerSpan('drawOverlay');
  const WORK = registerSpan('work');
  const NAP = registerSpan('nap');
  const run = (id: number, ms: number, inside?: () => void) => {
    beginSpan(id);
    inside?.();
    vi.advanceTimersByTime(ms);
    endSpan(id);
  };

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['performance'], now: 0 });
    watchSpans(true);
  });
  afterEach(() => watchSpans(false));

  it('splits each frame into its parts, without what is inside them and without the devtools', () => {
    const frames = new FrameHistory();
    run(FRAME, 1, () => {
      run(WORK, 2, () => run(NAP, 3));
      run(OVERLAY, 1, () => run(NAP, 4));
    });
    frames.update();
    expect(frames.length).toBe(1);
    expect(frames.timeAt(0)).toBe(6);
    expect(Object.fromEntries(frames.listParts(0).map(({ name, time }) => [name, time]))).toEqual({
      nap: 3,
      work: 2,
      frame: 1,
    });
  });

  it('compares a frame with the others, and all of them with the longest', () => {
    const frames = new FrameHistory();
    for (const ms of [2, 2, 20]) run(FRAME, 0, () => run(WORK, ms));
    frames.update();
    expect(frames.listParts(2)[0]).toEqual({ name: 'work', time: 20, compared: 2 });
    expect(frames.listParts(null)[0]).toEqual({ name: 'work', time: 8, compared: 20 });
  });

  it('counts the frames of a second, also while it is frozen', () => {
    const frames = new FrameHistory();
    const runFor = (count: number, interval: number) => {
      for (let i = 0; i < count; i++) {
        run(FRAME, 2);
        vi.advanceTimersByTime(interval - 2);
      }
      frames.update();
    };
    runFor(1, 20);
    expect(frames.framesPerSecond).toBeNull();
    runFor(50, 20);
    expect(frames.framesPerSecond).toBe(50);
    frames.isFrozen = true;
    runFor(60, 40);
    expect(frames.framesPerSecond).toBe(25);
  });

  it('keeps the newest frames, and none while it is frozen', () => {
    const frames = new FrameHistory();
    for (let i = 0; i < FRAME_CAPACITY + 5; i++) run(FRAME, i);
    frames.update();
    expect(frames.length).toBe(FRAME_CAPACITY);
    expect(frames.timeAt(FRAME_CAPACITY - 1)).toBe(FRAME_CAPACITY + 4);
    expect(frames.timeAt(0)).toBe(5);
    frames.isFrozen = true;
    run(FRAME, 999);
    frames.update();
    expect(frames.timeAt(FRAME_CAPACITY - 1)).toBe(FRAME_CAPACITY + 4);
  });
});

describe('RecordedTrace', () => {
  const NAMES = ['frame', 'work'];
  const track = (thread: string, spans: readonly (readonly [number, number, number])[]): TraceTrack => ({
    thread,
    names: NAMES,
    ids: Int32Array.from(spans, ([id]) => id),
    starts: Float64Array.from(spans, ([, start]) => start),
    durations: Float64Array.from(spans, ([, , duration]) => duration),
  });
  const trace = new RecordedTrace(
    [
      track('Game', [[0, 100, 10], [1, 101, 2], [0, 110, 30], [1, 111, 25], [0, 140, 10], [1, 141, 2]]),
      track('bots', [[1, 105, 1]]),
    ],
    16,
    'traces/a.json',
  );

  it('finds the slow frames, and starts at the slowest', () => {
    expect(trace.duration).toBe(50);
    expect(trace.slowFrames).toEqual([{ number: 2, start: 10, duration: 30 }]);
    const { from, to } = trace.rangeOfSlowest();
    expect(from).toBeLessThan(10);
    expect(to).toBeGreaterThan(40);
    // The peak of the overview is where the slow frame is.
    const { overview } = trace;
    expect([overview[0], overview[overview.length / 2], overview[overview.length - 1]]).toEqual([10, 30, 10]);
  });

  it('places the spans that are in view, by their depth', () => {
    const boxes = trace.listBoxes(0, { from: 10, to: 40 }, 300);
    expect(boxes.map(({ index, row, x, width, isSlow, isSlowFrame }) => [index, row, x, width, isSlow, isSlowFrame])).toEqual([
      [0, 0, -100, 100, false, false],
      [2, 0, 0, 300, false, true],
      [3, 1, 10, 250, true, false],
      [4, 0, 300, 100, false, false],
    ]);
  });

  it('draws neighbors together that are too narrow to tell apart', () => {
    const many = new RecordedTrace([track('Game', Array.from({ length: 1000 }, (_, i) => [1, i, 1] as const))], 16, 'a.json');
    expect(many.listBoxes(0, { from: 0, to: 1000 }, 100).length).toBeLessThan(5);
  });

  it('describes a span', () => {
    expect(trace.describe(0, 3)).toEqual({ name: 'work', time: 25, usual: 2, start: 11, parent: 'frame', thread: 'Game' });
    expect(trace.describe(1, 0)).toMatchObject({ usual: null, parent: null, thread: 'bots' });
  });
});

describe('worldModel', () => {
  it('reads fields of resources and of rows, and none of what is gone', () => {
    const store = new WorldStore();
    store.resource(Score);
    const entity = store.spawn();
    store.table(Enemy).insert(entity, { hp: 7 });
    expect(listWorldParts(store)).toEqual([
      { name: 'Score', rowCount: null },
      { name: 'Enemy', rowCount: 1 },
    ]);
    expect(readField(store, { part: 'Score', entity: null, field: 'points' })).toBe('3');
    expect(readField(store, { part: 'Enemy', entity, field: 'hp' })).toBe('7');
    expect(readField(store, { part: 'Enemy', entity: entity + 1, field: 'hp' })).toBeNull();
    expect(readField(store, { part: 'Enemy', entity, field: 'mana' })).toBeNull();
  });

  it('knows for a moment that a value has changed', () => {
    const changes = new ChangeWatch();
    const path = { part: 'Score', entity: null, field: 'points' };
    expect(changes.isRecent(path, '1', 0)).toBe(false);
    expect(changes.isRecent(path, '2', 100)).toBe(true);
    expect(changes.isRecent(path, '2', 300)).toBe(true);
    expect(changes.isRecent(path, '2', 1000)).toBe(false);
  });
});

describe('formatTrace', () => {
  it('writes a row for each thread, with times in microseconds', () => {
    let text = '';
    formatTrace(
      [
        { thread: 'Game', names: ['frame'], ids: Int32Array.of(0), starts: Float64Array.of(1.5), durations: Float64Array.of(0.25) },
        { thread: 'bots', names: ['a', 'say "hi"'], ids: Int32Array.of(1), starts: Float64Array.of(2), durations: Float64Array.of(1) },
      ],
      (part) => (text += part),
    );
    expect(JSON.parse(text).traceEvents).toEqual([
      { name: 'thread_name', ph: 'M', pid: 1, tid: 1, args: { name: 'Game' } },
      { name: 'thread_name', ph: 'M', pid: 1, tid: 2, args: { name: 'bots' } },
      { name: 'frame', ph: 'X', pid: 1, tid: 1, ts: 1500, dur: 250 },
      { name: 'say "hi"', ph: 'X', pid: 1, tid: 2, ts: 2000, dur: 1000 },
    ]);
  });

  it('writes a trace that is longer than one part', () => {
    const count = 10_000;
    const starts = Float64Array.from({ length: count }, (_, i) => i);
    let text = '';
    formatTrace(
      [{ thread: 'Game', names: ['frame'], ids: new Int32Array(count), starts, durations: new Float64Array(count) }],
      (part) => (text += part),
    );
    expect(JSON.parse(text).traceEvents).toHaveLength(count + 1);
  });
});

describe('devtools', () => {
  /** Runs a game with the devtools. `drawn` gets the texts of the last frame. */
  function startGame() {
    const drawn: string[] = [];
    const places = new Map<string, { x: number; y: number }>();
    /** Called each time the panel is painted. */
    const painted = vi.fn();
    vi.spyOn(GpuGuiRenderer.prototype, 'submitGuiCommands').mockImplementation((commands) => {
      // The picture of the panel is drawn by a renderer without texts.
      if (commands.every(({ kind }) => kind !== 'text')) return;
      painted();
      places.clear();
      drawn.length = 0;
      for (const command of commands) {
        if (command.kind !== 'text') continue;
        drawn.push(command.text);
        places.set(command.text, { x: command.x + 1, y: command.y + 1 });
      }
    });
    const render = vi.spyOn(GpuGuiRenderer.prototype, 'render');
    const isPanelShown = (): boolean => {
      render.mockClear();
      runFrame();
      return render.mock.calls.length > 0;
    };
    vi.useFakeTimers({ toFake: ['performance'] });
    const hal = createNativeHal();
    const seenKeys: string[][] = [];
    const game = defineGame({
      onRender: (app) => seenKeys.push([...app.hal!.input.getPressedKeys()]),
    });
    game.store.resource(Score);
    const logPaths = { stdout: join(dir, 'stdout.log'), stderr: join(dir, 'stderr.log') };
    writeFileSync(logPaths.stdout, 'hello\n');
    writeFileSync(logPaths.stderr, 'broken\n');
    game.run(hal, createDevtools(game, hal, logPaths, join(dir, 'traces')));
    const input = hal.input as HeadlessInputDevice;
    const window = hal.window as HeadlessWindowSurface;
    let now = 0;
    const runFrame = () => {
      now += 1000 / 60;
      vi.advanceTimersByTime(1000 / 60);
      window.stepFrame(now);
    };
    const click = (label: string) => {
      const place = [...places].find(([text]) => text.startsWith(label))![1];
      input.setMousePosition(place.x, place.y);
      runFrame();
      input.setMouseButton(0, true);
      runFrame();
      input.setMouseButton(0, false);
      runFrame();
    };
    const pressF12 = () => {
      input.setKey('F12', true);
      runFrame();
      input.setKey('F12', false);
    };
    return { game, input, window, drawn, places, painted, isPanelShown, seenKeys, runFrame, click, pressF12 };
  }

  it('shows the frames of the game after F12, and hides on the next F12', () => {
    const { drawn, isPanelShown, pressF12, input } = startGame();
    expect(isPanelShown()).toBe(false);
    input.requestPointerLock();
    pressF12();
    expect(input.pointerLocked).toBe(false);
    expect(drawn).toEqual(expect.arrayContaining(['Frame', 'Log', '1 error', 'World']));
    expect(isPanelShown()).toBe(true);
    pressF12();
    expect(isPanelShown()).toBe(false);
  });

  it('lists the output of the game, or only its errors', () => {
    const { drawn, runFrame, click, pressF12 } = startGame();
    pressF12();
    runFrame();
    click('Log');
    expect(drawn).toEqual(expect.arrayContaining(['hello', 'broken']));
    click('Errors 1');
    expect(drawn).toContain('broken');
    expect(drawn).not.toContain('hello');
  });

  it('keeps input from the game only while the mouse is over the panel', () => {
    const { input, window, seenKeys, runFrame, pressF12 } = startGame();
    pressF12();
    input.setKey('KeyW', true);
    input.setMousePosition(10, 10);
    runFrame();
    expect(seenKeys.at(-1)).toEqual(['KeyW']);
    input.setMousePosition(10, window.height - 10);
    runFrame();
    expect(seenKeys.at(-1)).toEqual([]);
    pressF12();
    runFrame();
    expect(seenKeys.at(-1)).toEqual(['KeyW']);
  });

  it('folds into its bar, and is resized by its top edge', () => {
    const { input, window, drawn, seenKeys, runFrame, pressF12 } = startGame();
    pressF12();
    runFrame();
    const drag = (fromY: number, toY: number) => {
      input.setMousePosition(400, fromY);
      runFrame();
      input.setMouseButton(0, true);
      runFrame();
      input.setMousePosition(400, toY);
      runFrame();
      input.setMouseButton(0, false);
      runFrame();
    };
    input.setKey('KeyW', true);
    const top = window.height - BAR_HEIGHT - 236;
    drag(top + 3, top - 97);
    input.setMousePosition(400, top - 50);
    runFrame();
    expect(seenKeys.at(-1)).toEqual([]);

    input.setMousePosition(window.width - 30, top - 100 + BAR_HEIGHT / 2);
    runFrame();
    input.setMouseButton(0, true);
    runFrame();
    input.setMouseButton(0, false);
    runFrame();
    input.setMousePosition(400, top);
    runFrame();
    expect(seenKeys.at(-1)).toEqual(['KeyW']);
    expect(drawn).toContain('Frame');
    expect(drawn).not.toContain('Average');
  });

  it('shows the fields of the world, and keeps a pinned one in the other tabs', () => {
    const { drawn, input, places, runFrame, click, pressF12 } = startGame();
    pressF12();
    runFrame();
    click('World');
    click('Score');
    expect(drawn).toEqual(expect.arrayContaining(['points', '3', '1 field']));
    // The star is at the right of the value.
    const value = places.get('3')!;
    input.setMousePosition(value.x + 20, value.y + 9);
    runFrame();
    input.setMouseButton(0, true);
    runFrame();
    input.setMouseButton(0, false);
    runFrame();
    click('Log');
    expect(drawn).toEqual(expect.arrayContaining(['Pinned', 'Score', 'points', '3']));
  });

  it('keeps the tabs in place while their values change', () => {
    const { game, places, runFrame, pressF12 } = startGame();
    pressF12();
    runFrame();
    const labels = ['Log', 'World', 'Pause'];
    const before = labels.map((label) => places.get(label)!.x);
    for (let i = 0; i < 500; i++) game.store.spawn();
    for (let i = 0; i < 10; i++) runFrame();
    expect([...places.keys()]).toContain('500 entities');
    expect(labels.map((label) => places.get(label)!.x)).toEqual(before);
  });

  it('paints the panel again only when it is due or used, and less often when that takes long', () => {
    const { runFrame, click, drawn, painted, isPanelShown, pressF12 } = startGame();
    pressF12();
    const countIn = (frames: number) => {
      painted.mockClear();
      for (let i = 0; i < frames; i++) runFrame();
      return painted.mock.calls.length;
    };
    const perSecond = countIn(60);
    expect(perSecond).toBeGreaterThanOrEqual(8);
    expect(perSecond).toBeLessThanOrEqual(10);

    painted.mockImplementation(() => vi.advanceTimersByTime(20));
    countIn(10);
    expect(countIn(50)).toBeLessThanOrEqual(1);
    expect(isPanelShown()).toBe(true);
    click('Log');
    expect(drawn).toContain('hello');
  });

  it('pauses, and steps one tick', () => {
    const { game, runFrame, click, pressF12 } = startGame();
    pressF12();
    runFrame();
    click('Pause');
    expect(game.paused).toBe(true);
    const ticks = game.loop.totalTicks;
    runFrame();
    expect(game.loop.totalTicks).toBe(ticks);
    click('Step');
    runFrame();
    expect(game.loop.totalTicks).toBe(ticks + 1);
  });

  it('records the frames between two clicks into a file, and shows them', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { drawn, runFrame, click, pressF12 } = startGame();
    pressF12();
    runFrame();
    click('Record trace');
    for (let i = 0; i < 5; i++) runFrame();
    click('Stop');
    await vi.waitFor(() => expect(log).toHaveBeenCalled());

    const [file] = readdirSync(join(dir, 'traces'));
    expect(log.mock.calls[0]![0]).toContain(file);
    const { traceEvents } = JSON.parse(readFileSync(join(dir, 'traces', file!), 'utf8'));
    const names = traceEvents.map(({ name }: { name: string }) => name);
    expect(names.filter((name: string) => name === 'stepFrame').length).toBeGreaterThanOrEqual(5);
    expect(names).toContain('onRender');

    runFrame();
    expect(drawn).toEqual(expect.arrayContaining(['Trace', 'Game', 'traces/']));
  });
});

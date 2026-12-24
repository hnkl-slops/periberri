import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addTraceThread,
  beginSpan,
  endSpan,
  isTracing,
  readSpans,
  registerSpan,
  SPAN_CAPACITY,
  spanName,
  startTrace,
  stopTrace,
  watchSpans,
  type TraceTrack,
} from './trace.ts';

const OUTER = registerSpan('outer');
const INNER = registerSpan('inner');

const spansOf = ({ names, ids, starts, durations }: TraceTrack) =>
  Array.from(ids, (id, i) => ({ name: names[id], start: starts[i], duration: durations[i] }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['performance', 'setTimeout', 'clearTimeout'], now: 0 });
});
afterEach(async () => {
  watchSpans(false);
  await stopTrace();
  vi.useRealTimers();
});

describe('trace', () => {
  it('records nested spans in the order they began', async () => {
    startTrace('Game');
    const from = performance.now();
    beginSpan(OUTER);
    vi.advanceTimersByTime(2);
    beginSpan(INNER);
    vi.advanceTimersByTime(3);
    endSpan(INNER);
    vi.advanceTimersByTime(1);
    endSpan(OUTER);
    const [track] = await stopTrace();
    expect(track!.thread).toBe('Game');
    expect(spansOf(track!)).toEqual([
      { name: 'outer', start: from, duration: 6 },
      { name: 'inner', start: from + 2, duration: 3 },
    ]);
  });

  it('gives a name one number', () => {
    expect(registerSpan('outer')).toBe(OUTER);
    expect(INNER).not.toBe(OUTER);
  });

  it('records nothing outside a trace', async () => {
    beginSpan(OUTER);
    endSpan(OUTER);
    expect(await stopTrace()).toEqual([]);
    startTrace('Game');
    expect(spansOf((await stopTrace())[0]!)).toEqual([]);
  });

  it('leaves out the spans that the start or the end of the trace cuts', async () => {
    beginSpan(OUTER);
    startTrace('Game');
    beginSpan(INNER);
    endSpan(INNER);
    endSpan(OUTER);
    beginSpan(OUTER);
    expect(spansOf((await stopTrace())[0]!).map(({ name }) => name)).toEqual(['inner']);
  });

  it('leaves out a span that an error kept from ending', async () => {
    startTrace('Game');
    beginSpan(OUTER);
    beginSpan(INNER);
    endSpan(OUTER);
    beginSpan(OUTER);
    endSpan(OUTER);
    expect(spansOf((await stopTrace())[0]!).map(({ name }) => name)).toEqual(['outer', 'outer']);
  });

  it('keeps the newest spans of a long trace', async () => {
    startTrace('Game');
    beginSpan(OUTER);
    for (let i = 0; i < SPAN_CAPACITY + 10; i++) {
      beginSpan(INNER);
      endSpan(INNER);
    }
    endSpan(OUTER);
    beginSpan(OUTER);
    endSpan(OUTER);
    const spans = spansOf((await stopTrace())[0]!);
    expect(spans).toHaveLength(SPAN_CAPACITY);
    expect(spans.filter(({ name }) => name === 'outer')).toHaveLength(1);
    expect(spans.at(-1)!.name).toBe('outer');
  });

  it('collects the tracks of other threads, and does not wait forever for one', async () => {
    const track: TraceTrack = {
      thread: 'bots',
      names: [],
      ids: new Int32Array(0),
      starts: new Float64Array(0),
      durations: new Float64Array(0),
    };
    const early = { start: vi.fn(), stop: async () => [track] };
    const late = { start: vi.fn(), stop: () => new Promise<never>(() => {}) };
    const removeEarly = addTraceThread(early);
    startTrace('Game');
    const removeLate = addTraceThread(late);
    expect(early.start).toHaveBeenCalledOnce();
    expect(late.start).toHaveBeenCalledOnce();

    const stopped = stopTrace();
    expect(isTracing()).toBe(false);
    await vi.advanceTimersByTimeAsync(3000);
    expect((await stopped).map(({ thread }) => thread)).toEqual(['Game', 'bots']);
    removeEarly();
    removeLate();
  });
});

describe('watchSpans', () => {
  const record = (id: number, ms: number) => {
    beginSpan(id);
    vi.advanceTimersByTime(ms);
    endSpan(id);
  };

  it('gives each finished span once, and those inside an open one after it has ended', () => {
    watchSpans(true);
    const seen: string[] = [];
    const visit = (id: number, _start: number, duration: number) => void seen.push(`${spanName(id)} ${duration}`);
    record(OUTER, 1);
    beginSpan(OUTER);
    record(INNER, 2);
    let next = readSpans(0, visit);
    expect(seen).toEqual(['outer 1']);
    endSpan(OUTER);
    next = readSpans(next, visit);
    readSpans(next, visit);
    expect(seen).toEqual(['outer 1', 'outer 2', 'inner 2']);
  });

  it('goes on while a trace starts and stops, which holds only its own spans', async () => {
    watchSpans(true);
    record(OUTER, 1);
    startTrace('Game');
    record(INNER, 2);
    const [track] = await stopTrace();
    expect(spansOf(track!).map(({ name }) => name)).toEqual(['inner']);
    record(OUTER, 3);
    let count = 0;
    readSpans(0, () => count++);
    expect(count).toBe(3);
  });

  it('does not end a trace when it is turned off', async () => {
    watchSpans(true);
    startTrace('Game');
    watchSpans(false);
    record(OUTER, 1);
    expect(spansOf((await stopTrace())[0]!)).toHaveLength(1);
  });
});

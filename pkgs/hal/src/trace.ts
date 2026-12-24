/**
 * Records when named parts of the program start and end, for a trace of each frame.
 *
 * It is in this package, below all others, because the HAL is measured too. Recording makes no objects, and while nobody
 * records, `beginSpan` and `endSpan` only check a flag.
 */

/** A name from `registerSpan`. */
export type SpanId = number;

/** The spans of one thread, in the order they began. Times are those of `performance.now()`. */
export interface TraceTrack {
  readonly thread: string;
  /** Names by `SpanId`. */
  readonly names: readonly string[];
  readonly ids: Int32Array;
  readonly starts: Float64Array;
  readonly durations: Float64Array;
}

/** Another thread that records into memory of its own while this one does. */
export interface TraceThread {
  start(): void;
  stop(): Promise<readonly TraceTrack[]>;
}

/** The newest spans are kept, up to this many. A power of two, so that a mask finds the slot of a span. */
export const SPAN_CAPACITY = 1 << 18;
const SLOT_MASK = SPAN_CAPACITY - 1;
const MAX_DEPTH = 256;
const STILL_OPEN = -1;
/** A thread in the middle of long work answers late, and one that has failed never does. */
const THREAD_ANSWER_MS = 3000;

const names: string[] = [];
const idsByName = new Map<string, SpanId>();
const threads = new Set<TraceThread>();

/** Whether spans go into the ring, for a trace or for `watchSpans`. */
let recording = false;
let tracing = false;
let watching = false;
/** The first span of the trace. */
let traceBegin = 0;
let threadName = '';
let ids = new Int32Array(0);
let starts = new Float64Array(0);
let durations = new Float64Array(0);
/** Spans begun since the recording started, of which the ring holds the last `SPAN_CAPACITY`. */
let begun = 0;
const openIds = new Int32Array(MAX_DEPTH);
const openIndexes = new Float64Array(MAX_DEPTH);
let depth = 0;

/** Gives `name` a number for `beginSpan`. Call it once, outside the code to measure. The same name has the same number. */
export function registerSpan(name: string): SpanId {
  const known = idsByName.get(name);
  if (known !== undefined) return known;
  const id = names.length;
  names.push(name);
  idsByName.set(name, id);
  return id;
}

/** Starts a span inside those that are open. Each needs an `endSpan` in the same turn of the event loop. */
export function beginSpan(id: SpanId): void {
  if (!recording || depth === MAX_DEPTH) return;
  const slot = begun & SLOT_MASK;
  ids[slot] = id;
  durations[slot] = STILL_OPEN;
  openIds[depth] = id;
  openIndexes[depth] = begun;
  depth++;
  begun++;
  starts[slot] = performance.now();
}

/** Ends the innermost open span `id`. Spans inside it that an error kept from ending are left out of the trace. */
export function endSpan(id: SpanId): void {
  if (!recording) return;
  const now = performance.now();
  let level = depth - 1;
  while (level >= 0 && openIds[level] !== id) level--;
  // It began before the recording did.
  if (level < 0) return;
  depth = level;
  const index = openIndexes[level]!;
  if (begun - index > SPAN_CAPACITY) return;
  const slot = index & SLOT_MASK;
  durations[slot] = now - starts[slot]!;
}

function startRecording(): void {
  if (recording) return;
  ids = new Int32Array(SPAN_CAPACITY);
  starts = new Float64Array(SPAN_CAPACITY);
  durations = new Float64Array(SPAN_CAPACITY);
  begun = 0;
  depth = 0;
  recording = true;
}

function stopRecordingIfUnused(): void {
  if (tracing || watching) return;
  recording = false;
  ids = new Int32Array(0);
  starts = new Float64Array(0);
  durations = new Float64Array(0);
}

export function isTracing(): boolean {
  return tracing;
}

/** Starts a trace on this thread, shown as `thread`, and on those of `addTraceThread`. */
export function startTrace(thread: string): void {
  if (tracing) return;
  threadName = thread;
  tracing = true;
  startRecording();
  traceBegin = begun;
  for (const other of threads) other.start();
}

/** Stops the trace. The first track is that of this thread. A thread that does not answer in time is left out. */
export async function stopTrace(): Promise<readonly TraceTrack[]> {
  if (!tracing) return [];
  tracing = false;
  const own = takeTrack();
  stopRecordingIfUnused();
  const others = await Promise.all([...threads].map(stopThread));
  return [own, ...others.flat()];
}

/** Records the spans of this thread for `readSpans` until this is called with false. A trace may run meanwhile. */
export function watchSpans(isWatched: boolean): void {
  watching = isWatched;
  if (isWatched) startRecording();
  else stopRecordingIfUnused();
}

/** The name of a span that `readSpans` or a track gives. */
export function spanName(id: SpanId): string {
  return names[id]!;
}

/**
 * Gives `visit` the finished spans from number `from` on, in the order they began, and returns the number to go on from.
 * The outermost span that is still open waits for a later call, with those inside it. Numbers start over at 0 when
 * `watchSpans` starts a recording.
 */
export function readSpans(from: number, visit: (id: SpanId, start: number, duration: number) => void): number {
  if (!recording) return 0;
  const end = depth > 0 ? openIndexes[0]! : begun;
  for (let index = Math.max(from, begun - SPAN_CAPACITY); index < end; index++) {
    const slot = index & SLOT_MASK;
    if (durations[slot] !== STILL_OPEN) visit(ids[slot]!, starts[slot]!, durations[slot]!);
  }
  return Math.max(from, end);
}

/** Lets `thread` take part in traces, at once if one is being recorded. Returns a function that takes it out again. */
export function addTraceThread(thread: TraceThread): () => void {
  threads.add(thread);
  if (tracing) thread.start();
  return () => {
    threads.delete(thread);
  };
}

function stopThread(thread: TraceThread): Promise<readonly TraceTrack[]> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve([]), THREAD_ANSWER_MS);
    void thread.stop().then((tracks) => {
      clearTimeout(timer);
      resolve(tracks);
    });
  });
}

/** Copies the finished spans of the trace out of the ring. */
function takeTrack(): TraceTrack {
  const first = Math.max(traceBegin, begun - SPAN_CAPACITY);
  let count = 0;
  for (let index = first; index < begun; index++) if (durations[index & SLOT_MASK] !== STILL_OPEN) count++;
  const track = {
    thread: threadName,
    names: [...names],
    ids: new Int32Array(count),
    starts: new Float64Array(count),
    durations: new Float64Array(count),
  };
  let to = 0;
  for (let index = first; index < begun; index++) {
    const slot = index & SLOT_MASK;
    if (durations[slot] === STILL_OPEN) continue;
    track.ids[to] = ids[slot]!;
    track.starts[to] = starts[slot]!;
    track.durations[to] = durations[slot]!;
    to++;
  }
  return track;
}

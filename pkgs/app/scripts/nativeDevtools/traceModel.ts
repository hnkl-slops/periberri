import type { TraceTrack } from '@periberri/hal';
import { isSlowerThanUsual } from './slowness.ts';

const FRAME = 'frame';
const MAX_SLOW_FRAMES = 20;
/** Spans narrower than this are drawn together with their neighbors. */
const MIN_WIDTH = 2;
const OVERVIEW_PARTS = 240;

export interface TraceLane {
  readonly thread: string;
  readonly track: TraceTrack;
  /** How many spans each span is in. */
  readonly depths: Uint16Array;
  /** How long each span took without those inside it. */
  readonly ownTimes: Float64Array;
  readonly rowCount: number;
  /** No span is longer, so that a search knows where to begin. */
  readonly longest: number;
}

export interface TracedFrame {
  readonly number: number;
  /** Milliseconds since the start of the trace. */
  readonly start: number;
  readonly duration: number;
}

/** A span as it is seen, or several that are too narrow to tell apart. `index` is that of the first. */
export interface TraceBox {
  readonly index: number;
  readonly row: number;
  readonly x: number;
  readonly width: number;
  /** Whether it took longer than usual, apart from the spans inside it. */
  readonly isSlow: boolean;
  readonly isSlowFrame: boolean;
}

export interface SpanDetails {
  readonly name: string;
  readonly time: number;
  /** The average of the other spans of the name in the trace, or null for the only one. */
  readonly usual: number | null;
  readonly start: number;
  readonly parent: string | null;
  readonly thread: string;
}

/** A part of the time of a trace, in milliseconds since its start. */
export interface TimeRange {
  readonly from: number;
  readonly to: number;
}

interface NameTimes {
  readonly sums: Float64Array;
  readonly ownSums: Float64Array;
  readonly counts: Float64Array;
}

/** A finished trace, ready to be drawn. */
export class RecordedTrace {
  readonly lanes: readonly TraceLane[];
  readonly frames: readonly TracedFrame[];
  readonly slowFrames: readonly TracedFrame[];
  /** Milliseconds from its first span to the end of its last. */
  readonly duration: number;
  /** The longest frame in each of many parts of the trace, which are all as long. */
  readonly overview: Float32Array;
  private readonly origin: number;
  private readonly times: readonly NameTimes[];

  /** `budget` is the most milliseconds that a frame may take. */
  constructor(tracks: readonly TraceTrack[], readonly budget: number, readonly file: string) {
    let origin = Number.POSITIVE_INFINITY;
    let end = Number.NEGATIVE_INFINITY;
    for (const { starts, durations } of tracks) {
      for (let i = 0; i < starts.length; i++) {
        origin = Math.min(origin, starts[i]!);
        end = Math.max(end, starts[i]! + durations[i]!);
      }
    }
    this.origin = Number.isFinite(origin) ? origin : 0;
    this.duration = Number.isFinite(end) ? end - this.origin : 0;
    this.lanes = tracks.map(layOutTrack);
    this.times = this.lanes.map(sumTimes);
    this.frames = listFrames(tracks[0], this.origin);
    this.overview = summarizeFrames(this.frames, this.duration);
    this.slowFrames = this.frames
      .filter(({ duration }) => duration > budget)
      .sort((a, b) => b.duration - a.duration)
      .slice(0, MAX_SLOW_FRAMES);
  }

  /** The time around the slowest frame, or all of a trace without frames. */
  rangeOfSlowest(): TimeRange {
    let slowest = this.frames[0];
    for (const frame of this.frames) if (frame.duration > slowest!.duration) slowest = frame;
    return slowest ? this.rangeOfFrame(slowest) : { from: 0, to: Math.max(1, this.duration) };
  }

  rangeOfFrame({ start, duration }: TracedFrame): TimeRange {
    return { from: start - duration * 0.15, to: start + duration * 1.45 };
  }

  /** The spans of a lane within `range`, on a picture `width` wide. */
  listBoxes(lane: number, { from, to }: TimeRange, width: number): TraceBox[] {
    const { track, depths, rowCount, longest } = this.lanes[lane]!;
    const { names, ids, starts, durations } = track;
    const frameId = names.indexOf(FRAME);
    const scale = width / (to - from);
    const boxes: TraceBox[] = [];
    /** For each row, the place in `boxes` of narrow spans that the next one may join. */
    const joinable = new Array<number>(rowCount).fill(-1);
    const last = this.origin + to;
    for (let i = findFirst(starts, this.origin + from - longest); i < starts.length && starts[i]! <= last; i++) {
      const x = (starts[i]! - this.origin - from) * scale;
      const right = x + durations[i]! * scale;
      if (right < 0) continue;
      const row = depths[i]!;
      const isSlow = this.isSlow(lane, i);
      const isNarrow = right - x < MIN_WIDTH;
      const joined = joinable[row]!;
      const before = joined < 0 ? undefined : boxes[joined];
      if (isNarrow && before && x - (before.x + before.width) < 1) {
        boxes[joined] = { ...before, width: Math.max(MIN_WIDTH, right - before.x), isSlow: before.isSlow || isSlow };
        continue;
      }
      joinable[row] = isNarrow ? boxes.length : -1;
      const isSlowFrame = ids[i] === frameId && durations[i]! > this.budget;
      boxes.push({ index: i, row, x, width: Math.max(MIN_WIDTH, right - x), isSlow, isSlowFrame });
    }
    return boxes;

    function findFirst(sorted: Float64Array, value: number): number {
      let low = 0;
      let high = sorted.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (sorted[middle]! < value) low = middle + 1;
        else high = middle;
      }
      return low;
    }
  }

  nameOf(lane: number, index: number): string {
    const { names, ids } = this.lanes[lane]!.track;
    return names[ids[index]!]!;
  }

  private usualOf(lane: number, index: number): number | null {
    const { ids, durations } = this.lanes[lane]!.track;
    const { sums, counts } = this.times[lane]!;
    const id = ids[index]!;
    return counts[id]! > 1 ? (sums[id]! - durations[index]!) / (counts[id]! - 1) : null;
  }

  private isSlow(lane: number, index: number): boolean {
    const { track, ownTimes } = this.lanes[lane]!;
    const { ownSums, counts } = this.times[lane]!;
    const id = track.ids[index]!;
    const own = ownTimes[index]!;
    return counts[id]! > 1 && isSlowerThanUsual(own, (ownSums[id]! - own) / (counts[id]! - 1));
  }

  describe(lane: number, index: number): SpanDetails {
    const { track, depths, thread } = this.lanes[lane]!;
    let parent = index - 1;
    while (parent >= 0 && depths[parent]! >= depths[index]!) parent--;
    return {
      name: this.nameOf(lane, index),
      time: track.durations[index]!,
      usual: this.usualOf(lane, index),
      start: track.starts[index]! - this.origin,
      parent: depths[index] === 0 || parent < 0 ? null : this.nameOf(lane, parent),
      thread,
    };
  }
}

function layOutTrack(track: TraceTrack): TraceLane {
  const { thread, starts, durations } = track;
  const depths = new Uint16Array(starts.length);
  const ownTimes = durations.slice();
  /** The spans around the current one, from the outermost. */
  const open: number[] = [];
  let rowCount = 1;
  let longest = 0;
  for (let i = 0; i < starts.length; i++) {
    let parent = open[open.length - 1];
    while (parent !== undefined && starts[i]! >= starts[parent]! + durations[parent]!) {
      open.pop();
      parent = open[open.length - 1];
    }
    if (parent !== undefined) ownTimes[parent] = ownTimes[parent]! - durations[i]!;
    depths[i] = open.length;
    open.push(i);
    rowCount = Math.max(rowCount, open.length);
    longest = Math.max(longest, durations[i]!);
  }
  return { thread, track, depths, ownTimes, rowCount, longest };
}

function sumTimes({ track: { names, ids, durations }, ownTimes }: TraceLane): NameTimes {
  const sums = new Float64Array(names.length);
  const ownSums = new Float64Array(names.length);
  const counts = new Float64Array(names.length);
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i]!;
    sums[id] = sums[id]! + durations[i]!;
    ownSums[id] = ownSums[id]! + ownTimes[i]!;
    counts[id] = counts[id]! + 1;
  }
  return { sums, ownSums, counts };
}

function listFrames(track: TraceTrack | undefined, origin: number): TracedFrame[] {
  const frames: TracedFrame[] = [];
  if (!track) return frames;
  const frameId = track.names.indexOf(FRAME);
  for (let i = 0; i < track.ids.length; i++) {
    if (track.ids[i] !== frameId) continue;
    frames.push({ number: frames.length + 1, start: track.starts[i]! - origin, duration: track.durations[i]! });
  }
  return frames;
}

function summarizeFrames(frames: readonly TracedFrame[], traceDuration: number): Float32Array {
  const parts = new Float32Array(OVERVIEW_PARTS);
  const toPart = (time: number): number => Math.min(OVERVIEW_PARTS - 1, Math.floor((time / traceDuration) * OVERVIEW_PARTS));
  frames.forEach(({ start, duration }, i) => {
    // The game waits after a frame until the next one starts.
    const end = frames[i + 1]?.start ?? start + duration;
    for (let part = toPart(start); part <= toPart(end); part++) parts[part] = Math.max(parts[part]!, duration);
  });
  return parts;
}

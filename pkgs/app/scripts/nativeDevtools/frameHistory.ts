import { readSpans, registerSpan, spanName, type SpanId } from '@periberri/hal';

/** How many frames the graph shows. */
export const FRAME_CAPACITY = 240;
const FRAME_SPAN = registerSpan('frame');
/** The devtools and the title bar draw in it. A built game has no devtools, so this is left out of its frames. */
const OVERLAY_SPAN = registerSpan('drawOverlay');
const MAX_SPAN_NAMES = 512;
/** A rate over a shorter time would change too fast to be read. */
const RATE_INTERVAL_MS = 500;

export interface FramePart {
  readonly name: string;
  /** Milliseconds without the parts inside it. */
  readonly time: number;
  /** The average of the other frames for one frame, and the longest time for all of them. */
  readonly compared: number;
}

/** How long the game took for each of the newest frames, and for each part of them. */
export class FrameHistory {
  /** Keeps the frames that are shown while one of them is looked at. */
  isFrozen = false;
  /** How many frames the game shows in a second now, also while the history is frozen. Null until it is known. */
  framesPerSecond: number | null = null;
  private rateStart: number | null = null;
  private rateCount = 0;
  private count = 0;
  private cursor = 0;
  private readonly starts = new Float64Array(FRAME_CAPACITY);
  private readonly durations = new Float64Array(FRAME_CAPACITY);
  /** A row of times by `SpanId` for each frame. */
  private readonly parts = new Float32Array(FRAME_CAPACITY * MAX_SPAN_NAMES);
  private spanNameCount = 0;

  private row = -1;
  private readonly openIds: SpanId[] = [];
  private readonly openEnds: number[] = [];

  /** Starts over with spans from a new recording. */
  restart(): void {
    this.cursor = 0;
    this.row = -1;
    this.framesPerSecond = null;
    this.rateStart = null;
    this.openIds.length = 0;
    this.openEnds.length = 0;
  }

  /** Takes in the frames that have ended since the last call. */
  update(): void {
    this.cursor = readSpans(this.cursor, (id, start, duration) => {
      if (id === FRAME_SPAN) this.measureRate(start);
      if (!this.isFrozen) this.addSpan(id, start, duration);
    });
  }

  private measureRate(start: number): void {
    if (this.rateStart === null) {
      this.rateStart = start;
      this.rateCount = 0;
      return;
    }
    this.rateCount++;
    const elapsed = start - this.rateStart;
    if (elapsed < RATE_INTERVAL_MS) return;
    this.framesPerSecond = (this.rateCount * 1000) / elapsed;
    this.rateStart = start;
    this.rateCount = 0;
  }

  private addSpan(id: SpanId, start: number, duration: number): void {
    const { openIds, openEnds } = this;
    while (openEnds.length > 0 && start >= openEnds[openEnds.length - 1]!) {
      openIds.pop();
      openEnds.pop();
    }
    if (id === FRAME_SPAN) {
      this.row = this.count % FRAME_CAPACITY;
      this.count++;
      this.starts[this.row] = start;
      this.durations[this.row] = duration;
      this.parts.fill(0, this.row * MAX_SPAN_NAMES, (this.row + 1) * MAX_SPAN_NAMES);
    }
    const parent = openIds[openIds.length - 1];
    // Between two frames the game only waits for the next one.
    if (id !== FRAME_SPAN && parent === undefined) return;
    if (parent === OVERLAY_SPAN || id >= MAX_SPAN_NAMES) return;
    const base = this.row * MAX_SPAN_NAMES;
    if (parent !== undefined) this.parts[base + parent] = this.parts[base + parent]! - duration;
    if (id === OVERLAY_SPAN) {
      this.durations[this.row] = this.durations[this.row]! - duration;
    } else {
      this.parts[base + id] = this.parts[base + id]! + duration;
      this.spanNameCount = Math.max(this.spanNameCount, id + 1);
    }
    openIds.push(id);
    openEnds.push(start + duration);
  }

  get length(): number {
    return Math.min(this.count, FRAME_CAPACITY);
  }

  private rowAt(index: number): number {
    return (this.count - this.length + index) % FRAME_CAPACITY;
  }

  /** Milliseconds that the game took for a frame, of which 0 is the oldest one. */
  timeAt(index: number): number {
    return this.durations[this.rowAt(index)]!;
  }

  /** Milliseconds from the start of a frame to the end of the newest one. */
  ageAt(index: number): number {
    const newest = this.rowAt(this.length - 1);
    return this.starts[newest]! + this.durations[newest]! - this.starts[this.rowAt(index)]!;
  }

  /** The parts of the frame `selected`, or the average of all for null, from the longest on. */
  listParts(selected: number | null): FramePart[] {
    const { length } = this;
    const found: FramePart[] = [];
    if (length === 0) return found;
    const selectedRow = selected === null ? -1 : this.rowAt(selected);
    for (let id = 0; id < this.spanNameCount; id++) {
      let sum = 0;
      let longest = 0;
      for (let row = 0; row < length; row++) {
        const time = this.parts[row * MAX_SPAN_NAMES + id]!;
        sum += time;
        if (time > longest) longest = time;
      }
      if (longest <= 0) continue;
      if (selected === null) {
        found.push({ name: spanName(id), time: sum / length, compared: longest });
      } else {
        const time = this.parts[selectedRow * MAX_SPAN_NAMES + id]!;
        found.push({ name: spanName(id), time, compared: length > 1 ? (sum - time) / (length - 1) : time });
      }
    }
    return found.sort((a, b) => b.time - a.time);
  }
}

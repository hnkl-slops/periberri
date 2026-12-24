import type { GameApp } from '@periberri/core';
import { copyText } from './clipboard.ts';
import { FrameHistory } from './frameHistory.ts';
import type { LogEntry, LogHistory } from './logHistory.ts';
import type { Palette } from './look.ts';
import type { RecordedTrace, TimeRange } from './traceModel.ts';
import { ChangeWatch, isSameField, type FieldPath } from './worldModel.ts';

export type PanelTab = 'frame' | 'log' | 'world' | 'trace';

export const BAR_HEIGHT = 44;
const MIN_BODY_HEIGHT = 120;
/** The part of the window that the panel leaves to the game. */
const MIN_GAME_HEIGHT = 80;
const DEFAULT_BODY_HEIGHT = 236;
/** The threads of a trace need more room than a list. */
const TRACE_BODY_HEIGHT = 300;
const COPIED_MS = 1200;
/** The narrowest part of a trace that can be looked at, in milliseconds. */
const MIN_RANGE_MS = 0.02;

export interface SelectedSpan {
  readonly lane: number;
  readonly index: number;
}

/** What the devtools show. The components change it through its methods, and it outlives the tab they are in. */
export class PanelState {
  readonly frames = new FrameHistory();
  readonly changes = new ChangeWatch();
  /** Without its body, the panel is one bar at the bottom of the window. */
  isOpen = true;
  tab: PanelTab = 'frame';
  private bodyHeight: number | null = null;

  /** Of the frames that `frames` holds, from the oldest one. */
  selectedFrame: number | null = null;

  showsErrorsOnly = false;
  selectedEntry: LogEntry | null = null;
  private copiedAt = Number.NEGATIVE_INFINITY;

  part: string | null = null;
  entity: number | null = null;
  field: string | null = null;
  pins: readonly FieldPath[] = [];

  trace: RecordedTrace | null = null;
  range: TimeRange = { from: 0, to: 1 };
  /** How far the threads are scrolled down. */
  laneScroll = 0;
  selectedSpan: SelectedSpan | null = null;

  constructor(
    readonly game: GameApp,
    readonly log: LogHistory,
    readonly palette: Palette,
    /** Draws the panel again. */
    private readonly redraw: () => void,
  ) {}

  /** The most milliseconds that a frame may take for the game to keep up with its ticks. */
  get budget(): number {
    return this.game.loop.fixedDt * 1000;
  }

  bodyHeightIn(windowHeight: number): number {
    if (!this.isOpen) return 0;
    const wanted = this.bodyHeight ?? (this.tab === 'trace' ? TRACE_BODY_HEIGHT : DEFAULT_BODY_HEIGHT);
    return Math.round(Math.max(MIN_BODY_HEIGHT, Math.min(windowHeight - BAR_HEIGHT - MIN_GAME_HEIGHT, wanted)));
  }

  resizeBody(height: number): void {
    this.bodyHeight = Math.max(MIN_BODY_HEIGHT, height);
    this.redraw();
  }

  toggleBody(): void {
    this.isOpen = !this.isOpen;
    this.redraw();
  }

  showTab(tab: PanelTab): void {
    this.tab = tab;
    this.isOpen = true;
    this.redraw();
  }

  /** Shows one frame until it is selected again. No newer ones come in meanwhile. */
  selectFrame(index: number | null): void {
    this.selectedFrame = index === this.selectedFrame ? null : index;
    this.frames.isFrozen = this.selectedFrame !== null;
    this.redraw();
  }

  showErrorsOnly(showsErrorsOnly: boolean): void {
    this.showsErrorsOnly = showsErrorsOnly;
    this.redraw();
  }

  selectEntry(entry: LogEntry): void {
    this.selectedEntry = isSameEntry(entry, this.selectedEntry) ? null : entry;
    this.copiedAt = Number.NEGATIVE_INFINITY;
    this.redraw();
  }

  copySelectedEntry(): void {
    if (this.tab !== 'log' || !this.selectedEntry || !copyText(this.selectedEntry.text)) return;
    this.copiedAt = performance.now();
    this.redraw();
  }

  get hasJustCopied(): boolean {
    return performance.now() - this.copiedAt < COPIED_MS;
  }

  selectPart(part: string): void {
    if (part === this.part) return;
    this.part = part;
    this.entity = null;
    this.field = null;
    this.redraw();
  }

  selectEntity(entity: number): void {
    this.entity = entity;
    this.redraw();
  }

  selectField(field: string): void {
    this.field = field === this.field ? null : field;
    this.redraw();
  }

  isPinned(path: FieldPath): boolean {
    return this.pins.some((pin) => isSameField(pin, path));
  }

  togglePin(path: FieldPath): void {
    this.pins = this.isPinned(path) ? this.pins.filter((pin) => !isSameField(pin, path)) : [...this.pins, path];
    this.redraw();
  }

  showTrace(trace: RecordedTrace): void {
    this.trace = trace;
    this.range = trace.rangeOfSlowest();
    this.laneScroll = 0;
    this.selectedSpan = null;
    this.showTab('trace');
  }

  showRange({ from, to }: TimeRange): void {
    if (!this.trace) return;
    const longest = Math.max(MIN_RANGE_MS, this.trace.duration);
    const length = Math.max(MIN_RANGE_MS, Math.min(longest, to - from));
    const start = Math.max(0, Math.min(longest - length, from));
    this.range = { from: start, to: start + length };
    this.redraw();
  }

  /** Makes the range `factor` times as long, around the part `at` of it from 0 to 1. */
  zoomRange(factor: number, at: number): void {
    const { from, to } = this.range;
    const center = from + (to - from) * at;
    this.showRange({ from: center - (center - from) * factor, to: center + (to - center) * factor });
  }

  scrollLanes(laneScroll: number): void {
    this.laneScroll = laneScroll;
    this.redraw();
  }

  selectSpan(span: SelectedSpan | null): void {
    this.selectedSpan = span;
    this.redraw();
  }
}

/** An entry is another object once the game has written its line again. */
export const isSameEntry = (a: LogEntry, b: LogEntry | null): boolean => b !== null && a.seconds === b.seconds && a.text === b.text;

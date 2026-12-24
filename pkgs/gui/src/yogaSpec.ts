/**
 * The numeric layout spec that `yogaLayout.ts` writes and every Yoga solver reads.
 * `native/periberri-gui/src/layout.rs` reads the same layout of fields.
 */

/** Floats per node in the spec. Nodes are stored in depth-first order. */
export const NODE_FLOATS = 35;

/** Offsets of the fields of one node. */
export const FIELD = {
  flags: 0,
  alignItems: 1,
  justifyContent: 2,
  gap: 3,
  /** Four floats: top, right, bottom, left. */
  padding: 4,
  /** Four floats: top, right, bottom, left. */
  margin: 8,
  /** One `[UNIT, value]` pair per `DIMENSION`. */
  dimensions: 12,
  flexGrow: 32,
  flexShrink: 33,
  childCount: 34,
} as const;

export const FLAG = {
  row: 1,
  scroll: 2,
  absolute: 4,
  /** The node is a leaf sized by the measure callback. */
  text: 8,
  /** The flex basis is 0 instead of the content size. */
  zeroBasis: 16,
} as const;

export const DIMENSION = {
  width: 0,
  height: 1,
  minWidth: 2,
  maxWidth: 3,
  minHeight: 4,
  maxHeight: 5,
  left: 6,
  right: 7,
  top: 8,
  bottom: 9,
} as const;

export const UNIT = { undefined: 0, point: 1, percent: 2, auto: 3 } as const;

/** Floats per solved node: left, top, width, height, bottom margin, bottom padding. Offsets are relative to the parent. */
export const BOX_FLOATS = 6;

/** Yoga's width mode for "no limit". */
export const MEASURE_UNDEFINED = 0;

/** Sizes the text node at `index` of the spec for the width Yoga offers. */
export type MeasureNode = (index: number, width: number, widthMode: number) => { width: number; height: number };

/**
 * Solves the first `nodeCount` nodes of `spec` and writes `BOX_FLOATS` floats per node into `boxes`.
 */
export type SolveLayout = (
  spec: Float32Array,
  viewportWidth: number,
  viewportHeight: number,
  measure: MeasureNode,
  boxes: Float32Array,
  nodeCount: number,
) => void;

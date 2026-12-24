/**
 * Yoga solver backed by the WebAssembly build of `yoga-layout`.
 * Native builds replace this file with `yogaSolver.native.ts`.
 */

import Yoga, { Align, Edge, FlexDirection, Gutter, Justify, Overflow, PositionType, type Node as YogaNode } from 'yoga-layout';
import { BOX_FLOATS, DIMENSION, FIELD, FLAG, NODE_FLOATS, UNIT, type MeasureNode, type SolveLayout } from './yogaSpec.ts';

const config = Yoga.Config.create();
// Layout stays in fractional units: the render targets pick the pixel grid.
config.setPointScaleFactor(0);

const ALIGN = [Align.FlexStart, Align.Center, Align.FlexEnd, Align.Stretch];
const JUSTIFY = [
  Justify.FlexStart,
  Justify.Center,
  Justify.FlexEnd,
  Justify.SpaceBetween,
  Justify.SpaceAround,
  Justify.SpaceEvenly,
];
const EDGES = [Edge.Top, Edge.Right, Edge.Bottom, Edge.Left];

type Length = number | `${number}%` | undefined;

function length(spec: Float32Array, at: number, which: number): Length {
  const slot = at + FIELD.dimensions + which * 2;
  const value = spec[slot + 1]!;
  if (spec[slot] === UNIT.point) return value;
  if (spec[slot] === UNIT.percent) return `${value}%`;
  return undefined;
}

/** Only a width or a height can be `auto`. */
function size(spec: Float32Array, at: number, which: number): Length | 'auto' {
  return spec[at + FIELD.dimensions + which * 2] === UNIT.auto ? 'auto' : length(spec, at, which);
}

class Solve {
  private cursor = 0;

  constructor(
    private readonly spec: Float32Array,
    private readonly measure: MeasureNode,
    private readonly boxes: Float32Array,
  ) {}

  build(): YogaNode {
    const index = this.cursor++;
    const spec = this.spec;
    const at = index * NODE_FLOATS;
    const flags = spec[at + FIELD.flags]!;
    const yoga = Yoga.Node.create(config);

    yoga.setFlexDirection(flags & FLAG.row ? FlexDirection.Row : FlexDirection.Column);
    yoga.setAlignItems(ALIGN[spec[at + FIELD.alignItems]!]!);
    yoga.setJustifyContent(JUSTIFY[spec[at + FIELD.justifyContent]!]!);
    yoga.setGap(Gutter.All, spec[at + FIELD.gap]!);
    if (flags & FLAG.scroll) yoga.setOverflow(Overflow.Scroll);
    EDGES.forEach((edge, i) => {
      yoga.setPadding(edge, spec[at + FIELD.padding + i]!);
      yoga.setMargin(edge, spec[at + FIELD.margin + i]!);
    });

    yoga.setWidth(size(spec, at, DIMENSION.width));
    yoga.setHeight(size(spec, at, DIMENSION.height));
    yoga.setMinWidth(length(spec, at, DIMENSION.minWidth));
    yoga.setMaxWidth(length(spec, at, DIMENSION.maxWidth));
    yoga.setMinHeight(length(spec, at, DIMENSION.minHeight));
    yoga.setMaxHeight(length(spec, at, DIMENSION.maxHeight));

    yoga.setPositionType(flags & FLAG.absolute ? PositionType.Absolute : PositionType.Relative);
    yoga.setPosition(Edge.Left, length(spec, at, DIMENSION.left));
    yoga.setPosition(Edge.Right, length(spec, at, DIMENSION.right));
    yoga.setPosition(Edge.Top, length(spec, at, DIMENSION.top));
    yoga.setPosition(Edge.Bottom, length(spec, at, DIMENSION.bottom));

    yoga.setFlexGrow(spec[at + FIELD.flexGrow]!);
    yoga.setFlexShrink(spec[at + FIELD.flexShrink]!);
    if (flags & FLAG.zeroBasis) yoga.setFlexBasis(0);

    if (flags & FLAG.text) {
      yoga.setMeasureFunc((width, widthMode) => this.measure(index, width, widthMode));
      return yoga;
    }
    const childCount = spec[at + FIELD.childCount]!;
    for (let i = 0; i < childCount; i++) yoga.insertChild(this.build(), i);
    return yoga;
  }

  read(yoga: YogaNode): void {
    const at = this.cursor++ * BOX_FLOATS;
    const boxes = this.boxes;
    boxes[at] = yoga.getComputedLeft();
    boxes[at + 1] = yoga.getComputedTop();
    boxes[at + 2] = yoga.getComputedWidth();
    boxes[at + 3] = yoga.getComputedHeight();
    boxes[at + 4] = yoga.getComputedMargin(Edge.Bottom);
    boxes[at + 5] = yoga.getComputedPadding(Edge.Bottom);
    const childCount = yoga.getChildCount();
    for (let i = 0; i < childCount; i++) this.read(yoga.getChild(i));
  }

  rewind(): void {
    this.cursor = 0;
  }
}

export const solveLayout: SolveLayout = (spec, viewportWidth, viewportHeight, measure, boxes) => {
  const solve = new Solve(spec, measure, boxes);
  const root = solve.build();
  root.calculateLayout(viewportWidth, viewportHeight);
  solve.rewind();
  solve.read(root);
  root.freeRecursive();
};

/**
 * Box layout of a `LayoutNode` tree. The tree is flattened into a numeric spec, a Yoga solver turns
 * the spec into boxes, and the boxes are copied back into the tree.
 */

import { measureTextIntrinsic } from './layout.ts';
import { normalizeEdges, type GuiStyle, type LayoutNode, type SizeValue } from './types.ts';
import {
  BOX_FLOATS,
  DIMENSION,
  FLAG,
  FIELD,
  MEASURE_UNDEFINED,
  NODE_FLOATS,
  UNIT,
  type MeasureNode,
} from './yogaSpec.ts';
import { solveLayout } from './yogaSolver.ts';

const ALIGN: Record<NonNullable<GuiStyle['alignItems']>, number> = {
  start: 0,
  center: 1,
  end: 2,
  stretch: 3,
};

const JUSTIFY: Record<NonNullable<GuiStyle['justifyContent']>, number> = {
  start: 0,
  center: 1,
  end: 2,
  'space-between': 3,
  'space-around': 4,
  'space-evenly': 5,
};

let spec = new Float32Array(NODE_FLOATS * 64);
let boxes = new Float32Array(BOX_FLOATS * 64);
const textNodes: (LayoutNode | undefined)[] = [];

function isRow(style: GuiStyle): boolean {
  return (style.direction ?? 'column') === 'row';
}

function isAbsolute(style: GuiStyle): boolean {
  return (style.position ?? 'relative') === 'absolute';
}

/** A column with `overflow: 'scroll'` scrolls its flow children instead of squeezing them. */
function scrolls(style: GuiStyle): boolean {
  return !isRow(style) && style.overflow === 'scroll';
}

function writeDimension(at: number, dimension: number, value: SizeValue | undefined): void {
  const slot = at + FIELD.dimensions + dimension * 2;
  if (value === undefined) return;
  if (value === 'auto') {
    spec[slot] = UNIT.auto;
    return;
  }
  if (typeof value === 'number') {
    spec[slot] = UNIT.point;
    spec[slot + 1] = value;
    return;
  }
  spec[slot] = UNIT.percent;
  spec[slot + 1] = parseFloat(value);
}

function inset(value: SizeValue | undefined): SizeValue | undefined {
  return value === 'auto' ? undefined : value;
}

/** Appends `node` and its descendants to the spec in depth-first order and returns the next free index. */
function writeNode(node: LayoutNode, parent: GuiStyle | null, index: number): number {
  if ((index + 1) * NODE_FLOATS > spec.length) {
    const grown = new Float32Array(Math.ceil(spec.length * 1.5));
    grown.set(spec);
    spec = grown;
  }
  const style = node.style;
  const at = index * NODE_FLOATS;
  spec.fill(0, at, at + NODE_FLOATS);
  const isText = node.hostType === 'text';
  textNodes[index] = isText ? node : undefined;

  let flags = 0;
  if (isRow(style)) flags |= FLAG.row;
  if (scrolls(style)) flags |= FLAG.scroll;
  if (isText) flags |= FLAG.text;
  spec[at + FIELD.alignItems] = ALIGN[style.alignItems ?? 'stretch'];
  spec[at + FIELD.justifyContent] = JUSTIFY[style.justifyContent ?? 'start'];
  spec[at + FIELD.gap] = style.gap ?? 0;

  const padding = normalizeEdges(style.padding);
  const margin = normalizeEdges(style.margin);
  (['top', 'right', 'bottom', 'left'] as const).forEach((side, edge) => {
    spec[at + FIELD.padding + edge] = padding[side];
    spec[at + FIELD.margin + edge] = margin[side];
  });

  writeDimension(at, DIMENSION.width, style.width);
  writeDimension(at, DIMENSION.height, style.height);
  writeDimension(at, DIMENSION.minWidth, style.minWidth);
  writeDimension(at, DIMENSION.maxWidth, style.maxWidth);
  writeDimension(at, DIMENSION.minHeight, style.minHeight);
  writeDimension(at, DIMENSION.maxHeight, style.maxHeight);

  if (parent) {
    const absolute = isAbsolute(style);
    if (absolute) flags |= FLAG.absolute;
    const left = inset(style.left);
    const right = inset(style.right);
    const top = inset(style.top);
    const bottom = inset(style.bottom);
    // An absolute box with no inset on an axis sits at the start edge of its parent, padding included.
    writeDimension(at, DIMENSION.left, left ?? (absolute && right === undefined ? 0 : undefined));
    writeDimension(at, DIMENSION.right, right);
    writeDimension(at, DIMENSION.top, top ?? (absolute && bottom === undefined ? 0 : undefined));
    writeDimension(at, DIMENSION.bottom, bottom);

    const grow = style.flexGrow ?? 0;
    const mainSize = isRow(parent) ? style.width : style.height;
    spec[at + FIELD.flexGrow] = grow;
    // A growing box without a size of its own takes only its share of the free space.
    if (grow > 0 && (mainSize === undefined || mainSize === 'auto')) flags |= FLAG.zeroBasis;
    // A text in a column keeps all of its lines.
    const keepsSize = scrolls(parent) || (isText && !isRow(parent));
    spec[at + FIELD.flexShrink] = keepsSize ? 0 : (style.flexShrink ?? 1);
  }
  spec[at + FIELD.flags] = flags;
  if (isText) return index + 1;

  spec[at + FIELD.childCount] = node.children.length;
  let next = index + 1;
  for (const child of node.children) next = writeNode(child, style, next);
  return next;
}

const measureNode: MeasureNode = (index, width, widthMode) => {
  const node = textNodes[index]!;
  const style = node.style;
  const fontSize = style.fontSize ?? 16;
  const nowrap = style.nowrap ?? false;
  return measureTextIntrinsic(
    node.props.text ?? '',
    fontSize,
    style.lineHeight ?? Math.round(fontSize * 1.4),
    nowrap || widthMode === MEASURE_UNDEFINED ? null : width,
    {
      nowrap,
      letterSpacing: style.letterSpacing,
      fontFamily: style.fontFamily,
      fontWeight: style.fontWeight,
      fontStyle: style.fontStyle,
    },
  );
};

/**
 * Copies the solved boxes back, turning parent-relative offsets into viewport positions.
 * Returns the index after the last descendant of `node`.
 */
function readNode(
  node: LayoutNode,
  index: number,
  originX: number,
  originY: number,
  parentOpacity: number,
  parentZIndex: number,
): number {
  const style = node.style;
  const at = index * BOX_FLOATS;
  const width = boxes[at + 2]!;
  const height = boxes[at + 3]!;
  let x = originX + boxes[at]!;
  let y = originY + boxes[at + 1]!;
  if (isAbsolute(style)) {
    // e.g. left: '50%', top: '50%', anchorX: 0.5, anchorY: 0.5 centres the box on that point.
    x -= (style.anchorX ?? 0) * width;
    y -= (style.anchorY ?? 0) * height;
  }
  node.rect.x = x;
  node.rect.y = y;
  node.rect.width = width;
  node.rect.height = height;
  node.effectiveOpacity = parentOpacity * (style.opacity ?? 1);
  node.effectiveZIndex = style.zIndex !== undefined ? style.zIndex : parentZIndex;

  if (node.hostType === 'text') return index + 1;

  const scrolling = scrolls(style);
  const firstChild = index + 1;
  node.maxScrollY = 0;
  if (scrolling) {
    // Children are laid out before the scroll range is known, so their boxes are visited twice.
    let contentBottom = 0;
    let child = firstChild;
    for (const childNode of node.children) {
      const childAt = child * BOX_FLOATS;
      if (!isAbsolute(childNode.style)) {
        contentBottom = Math.max(contentBottom, boxes[childAt + 1]! + boxes[childAt + 3]! + boxes[childAt + 4]!);
      }
      child = skipSubtree(childNode, child);
    }
    node.maxScrollY = Math.max(0, contentBottom + boxes[at + 5]! - height);
    node.scrollY = Math.max(0, Math.min(node.scrollY, node.maxScrollY));
  }

  let next = firstChild;
  for (const child of node.children) {
    const scrolled = scrolling && !isAbsolute(child.style) ? node.scrollY : 0;
    next = readNode(child, next, x, y - scrolled, node.effectiveOpacity, node.effectiveZIndex);
  }
  return next;
}

function skipSubtree(node: LayoutNode, index: number): number {
  if (node.hostType === 'text') return index + 1;
  let next = index + 1;
  for (const child of node.children) next = skipSubtree(child, next);
  return next;
}

function pixels(value: SizeValue | undefined, viewport: number): number {
  if (typeof value === 'number') return value;
  if (value === undefined || value === 'auto') return 0;
  return (viewport * parseFloat(value)) / 100;
}

/**
 * Computes the `rect` of every node in the tree within the viewport, along with the opacity,
 * z-index and scroll range each node ends up with. The root fills the viewport unless it sets a size.
 */
export function computeLayout(root: LayoutNode, viewportWidth: number, viewportHeight: number): void {
  const nodeCount = writeNode(root, null, 0);
  const style = root.style;
  if (style.width === undefined || style.width === 'auto') writeDimension(0, DIMENSION.width, viewportWidth);
  if (style.height === undefined || style.height === 'auto') writeDimension(0, DIMENSION.height, viewportHeight);
  if (nodeCount * BOX_FLOATS > boxes.length) boxes = new Float32Array(nodeCount * BOX_FLOATS);
  solveLayout(spec, viewportWidth, viewportHeight, measureNode, boxes, nodeCount);
  readNode(root, 0, pixels(style.left, viewportWidth), pixels(style.top, viewportHeight), 1, style.zIndex ?? 0);
  textNodes.length = 0;
}

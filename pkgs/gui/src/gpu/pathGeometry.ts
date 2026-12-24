/**
 * Polylines for `GpuPainter`: curves flattened to line segments, dash patterns, and the outline
 * polygons of a stroke. All lengths are in the units of the points given.
 */

import type { FillPoint } from './tessellation.ts';

export interface Polyline {
  readonly points: readonly FillPoint[];
  readonly closed: boolean;
}

export type LineCap = 'butt' | 'round' | 'square';
export type LineJoin = 'miter' | 'round' | 'bevel';

export interface StrokeStyle {
  readonly width: number;
  readonly cap: LineCap;
  readonly join: LineJoin;
  /** Canvas 2D's default `miterLimit`, which `GuiPainter` does not expose. */
  readonly miterLimit: number;
  /** Largest distance a flattened curve may stray from the true one. */
  readonly tolerance: number;
}

const TAU = Math.PI * 2;
const SAME_POINT_EPS = 1e-9;

/** Segments for an arc of `sweep` radians and `radius`, so no chord strays more than `tolerance`. */
function arcSegmentCount(radius: number, sweep: number, tolerance: number): number {
  if (radius <= tolerance) return Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2)));
  const step = 2 * Math.acos(1 - tolerance / radius);
  return Math.max(1, Math.min(1024, Math.ceil(Math.abs(sweep) / step)));
}

/**
 * The sweep Canvas 2D draws from `start` to `end`: at most one turn, and negative when
 * `counterclockwise`.
 */
export function canvasSweep(start: number, end: number, counterclockwise: boolean): number {
  if (!counterclockwise && end - start >= TAU) return TAU;
  if (counterclockwise && start - end >= TAU) return -TAU;
  const forward = (((end - start) % TAU) + TAU) % TAU;
  return counterclockwise ? (forward === 0 ? 0 : forward - TAU) : forward;
}

/** Points of an elliptical arc in its own space, first and last included. */
export function ellipsePoints(
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  rotation: number,
  start: number,
  sweep: number,
  tolerance: number,
): FillPoint[] {
  const steps = arcSegmentCount(Math.max(rx, ry), sweep, tolerance);
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const points: FillPoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const angle = start + (sweep * i) / steps;
    const x = Math.cos(angle) * rx;
    const y = Math.sin(angle) * ry;
    points.push([cx + x * cos - y * sin, cy + x * sin + y * cos]);
  }
  return points;
}

function same(a: FillPoint, b: FillPoint): boolean {
  return Math.abs(a[0] - b[0]) <= SAME_POINT_EPS && Math.abs(a[1] - b[1]) <= SAME_POINT_EPS;
}

/** Points without repeats, and for a closed line without the first point again at the end. */
function distinctPoints(line: Polyline): FillPoint[] {
  const points: FillPoint[] = [];
  for (const point of line.points) {
    if (points.length === 0 || !same(points.at(-1)!, point)) points.push(point);
  }
  if (line.closed && points.length > 1 && same(points[0]!, points.at(-1)!)) points.pop();
  return points;
}

/** Splits lines into the dashes of `pattern`, which starts over at the start of each line. */
export function dashPolylines(lines: readonly Polyline[], pattern: readonly number[]): Polyline[] {
  const total = pattern.reduce((sum, part) => sum + part, 0);
  if (total <= 0) return [...lines];
  const dashes: Polyline[] = [];
  for (const line of lines) {
    const points = distinctPoints(line);
    if (line.closed && points.length > 1) points.push(points[0]!);
    let index = 0;
    let remaining = pattern[0]!;
    let current: FillPoint[] | null = [points[0]!];
    for (let i = 1; i < points.length; i++) {
      let from = points[i - 1]!;
      const to = points[i]!;
      let length = Math.hypot(to[0] - from[0], to[1] - from[1]);
      while (length > remaining) {
        const t = remaining / length;
        const cut: FillPoint = [from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t];
        if (current) {
          current.push(cut);
          dashes.push({ points: current, closed: false });
          current = null;
        }
        length -= remaining;
        from = cut;
        index = (index + 1) % pattern.length;
        remaining = pattern[index]!;
        if (index % 2 === 0) current = [cut];
      }
      remaining -= length;
      current?.push(to);
    }
    if (current && current.length > 1) dashes.push({ points: current, closed: false });
  }
  return dashes;
}

function offset(point: FillPoint, normal: FillPoint, distance: number): FillPoint {
  return [point[0] + normal[0] * distance, point[1] + normal[1] * distance];
}

function leftNormal(direction: FillPoint): FillPoint {
  return [-direction[1], direction[0]];
}

/** Points of the arc around `center` from angle `start` through `sweep`, both ends left out. */
function arcBetween(center: FillPoint, radius: number, start: number, sweep: number, tolerance: number): FillPoint[] {
  const points = ellipsePoints(center[0], center[1], radius, radius, 0, start, sweep, tolerance);
  return points.slice(1, -1);
}

/**
 * Appends the left offset of the corner at `at`, where the line turns from `incoming` to
 * `outgoing`. On the outer side of the turn it adds the join; on the inner side it passes through
 * `at`, so the overlap of the two segments still fills under the nonzero rule.
 */
function appendJoin(
  out: FillPoint[],
  at: FillPoint,
  incoming: FillPoint,
  outgoing: FillPoint,
  half: number,
  style: StrokeStyle,
): void {
  const n0 = leftNormal(incoming);
  const n1 = leftNormal(outgoing);
  const from = offset(at, n0, half);
  const to = offset(at, n1, half);
  const cross = incoming[0] * outgoing[1] - incoming[1] * outgoing[0];
  const dot = incoming[0] * outgoing[0] + incoming[1] * outgoing[1];
  if (Math.abs(cross) <= 1e-9 && dot > 0) {
    out.push(from);
    return;
  }
  // A positive cross turns towards the offset side, which then lies inside the turn.
  if (cross > 0) {
    out.push(from, at, to);
    return;
  }
  out.push(from);
  const halfTurnCos = Math.sqrt(Math.max(0, (1 + dot) * 0.5));
  if (style.join === 'round') {
    const start = Math.atan2(n0[1], n0[0]);
    const sweep = canvasSweep(start, Math.atan2(n1[1], n1[0]), true);
    out.push(...arcBetween(at, half, start, sweep, style.tolerance));
  } else if (style.join === 'miter' && halfTurnCos > 0 && 1 / halfTurnCos <= style.miterLimit) {
    const bisector: FillPoint = [n0[0] + n1[0], n0[1] + n1[1]];
    const length = Math.hypot(bisector[0], bisector[1]);
    out.push(offset(at, [bisector[0] / length, bisector[1] / length], half / halfTurnCos));
  }
  out.push(to);
}

/** Appends the cap at `end` of a line arriving along `direction`, from its left side to its right. */
function appendCap(out: FillPoint[], end: FillPoint, direction: FillPoint, half: number, style: StrokeStyle): void {
  const n = leftNormal(direction);
  if (style.cap === 'round') {
    out.push(offset(end, n, half));
    out.push(...arcBetween(end, half, Math.atan2(n[1], n[0]), -Math.PI, style.tolerance));
    out.push(offset(end, n, -half));
    return;
  }
  const tip = style.cap === 'square' ? offset(end, direction, half) : end;
  out.push(offset(tip, n, half), offset(tip, n, -half));
}

/** The left offset of `points` with its joins. A closed line also joins its last point to its first. */
function leftSide(points: readonly FillPoint[], closed: boolean, half: number, style: StrokeStyle): FillPoint[] {
  const count = points.length;
  const segmentCount = closed ? count : count - 1;
  const directions: FillPoint[] = [];
  for (let i = 0; i < segmentCount; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % count]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    directions.push([(b[0] - a[0]) / length, (b[1] - a[1]) / length]);
  }
  const out: FillPoint[] = [];
  if (!closed) out.push(offset(points[0]!, leftNormal(directions[0]!), half));
  for (let i = closed ? 0 : 1; i < (closed ? count : count - 1); i++) {
    appendJoin(out, points[i]!, directions[(i + segmentCount - 1) % segmentCount]!, directions[i]!, half, style);
  }
  return out;
}

function lastDirection(points: readonly FillPoint[]): FillPoint {
  const a = points.at(-2)!;
  const b = points.at(-1)!;
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
}

function signedArea(polygon: readonly FillPoint[]): number {
  let area = 0;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!;
    const b = polygon[(i + 1) % polygon.length]!;
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area;
}

/**
 * Turns `contour` to the side of `sign`. The outline of an open line always turns to the negative
 * side, so every outer outline is made to turn that way too, and every hole the other way. Then a
 * nonzero fill of all of them is their union, whichever way each line was drawn.
 */
function turned(contour: FillPoint[], sign: 1 | -1): FillPoint[] {
  return signedArea(contour) * sign < 0 ? contour.reverse() : contour;
}

/** The caps of a line of zero length: a disc for round caps and an upright square for square ones. */
function zeroLengthCap(at: FillPoint, half: number, style: StrokeStyle): FillPoint[] | null {
  if (style.cap === 'round') return turned(ellipsePoints(at[0], at[1], half, half, 0, 0, TAU, style.tolerance).slice(0, -1), -1);
  if (style.cap === 'butt') return null;
  return turned(
    [
      [at[0] - half, at[1] - half],
      [at[0] + half, at[1] - half],
      [at[0] + half, at[1] + half],
      [at[0] - half, at[1] + half],
    ],
    -1,
  );
}

/**
 * The outlines of the stroke of `lines`, to fill together with the nonzero rule. An open line
 * gives one contour: its left side, the end cap, its right side backwards and the start cap.
 * A closed line gives its left and its right side as two contours.
 */
export function strokeOutlines(lines: readonly Polyline[], style: StrokeStyle): FillPoint[][] {
  const half = style.width * 0.5;
  const contours: FillPoint[][] = [];
  for (const line of lines) {
    const points = distinctPoints(line);
    if (points.length === 1 && line.points.length > 1) {
      // A line of zero length still shows its caps, the way Canvas 2D draws one.
      const dot = zeroLengthCap(points[0]!, half, style);
      if (dot) contours.push(dot);
      continue;
    }
    if (points.length < 2) continue;
    const reversed = [...points].reverse();
    if (line.closed && points.length === 2) {
      // There and back again: one side already goes round both segments and both turns.
      contours.push(turned(leftSide(points, true, half, style), -1));
      continue;
    }
    if (line.closed) {
      const sides = [leftSide(points, true, half, style), leftSide(reversed, true, half, style)];
      const outer = Math.abs(signedArea(sides[0]!)) >= Math.abs(signedArea(sides[1]!)) ? 0 : 1;
      contours.push(turned(sides[outer]!, -1), turned(sides[1 - outer]!, 1));
      continue;
    }
    const contour = leftSide(points, false, half, style);
    const forward = lastDirection(points);
    contour.push(offset(points.at(-1)!, leftNormal(forward), half));
    appendCap(contour, points.at(-1)!, forward, half, style);
    const back = leftSide(reversed, false, half, style);
    const backward = lastDirection(reversed);
    back.push(offset(reversed.at(-1)!, leftNormal(backward), half));
    contour.push(...back);
    appendCap(contour, reversed.at(-1)!, backward, half, style);
    contours.push(contour);
  }
  return contours;
}

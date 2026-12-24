/**
 * Ear-clipping triangulation of a simple polygon for the GUI fill-triangle pipeline.
 */

export type FillPoint = readonly [number, number];

export interface FillTriangle {
  readonly p0: FillPoint;
  readonly p1: FillPoint;
  readonly p2: FillPoint;
  /** Bit 0/1/2 is set when the edge opposite p0/p1/p2 lies on the polygon outline. */
  readonly boundaryMask: number;
}

const COINCIDENT_EPS = 1e-6;

function coincident(a: FillPoint, b: FillPoint): boolean {
  return Math.abs(a[0] - b[0]) <= COINCIDENT_EPS && Math.abs(a[1] - b[1]) <= COINCIDENT_EPS;
}

function cross(o: FillPoint, a: FillPoint, b: FillPoint): number {
  return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
}

function contains(a: FillPoint, b: FillPoint, c: FillPoint, p: FillPoint, winding: number): boolean {
  return (
    cross(a, b, p) * winding >= 0 && cross(b, c, p) * winding >= 0 && cross(c, a, p) * winding >= 0
  );
}

function isOutlineEdge(a: number, b: number, count: number): boolean {
  const distance = Math.abs(a - b);
  return distance === 1 || distance === count - 1;
}

/** Splits the polygon into triangles. Only edges of the outline are marked for anti-aliasing. */
export function triangulatePolygon(input: readonly FillPoint[]): FillTriangle[] {
  const points: FillPoint[] = [];
  for (const point of input) {
    const previous = points.at(-1);
    if (previous && coincident(previous, point)) continue;
    points.push(point);
  }
  while (points.length > 1 && coincident(points[0]!, points.at(-1)!)) points.pop();
  const count = points.length;
  if (count < 3) return [];

  let area = 0;
  for (let i = 0; i < count; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % count]!;
    area += a[0] * b[1] - b[0] * a[1];
  }
  const winding = area >= 0 ? 1 : -1;

  const remaining = Array.from(points.keys());
  const triangles: FillTriangle[] = [];
  const emit = (i0: number, i1: number, i2: number): void => {
    triangles.push({
      p0: points[i0]!,
      p1: points[i1]!,
      p2: points[i2]!,
      boundaryMask:
        (Number(isOutlineEdge(i1, i2, count)) << 0) |
        (Number(isOutlineEdge(i2, i0, count)) << 1) |
        (Number(isOutlineEdge(i0, i1, count)) << 2),
    });
  };

  while (remaining.length > 3) {
    let clipped = false;
    for (let i = 0; i < remaining.length; i++) {
      const i0 = remaining[(i + remaining.length - 1) % remaining.length]!;
      const i1 = remaining[i]!;
      const i2 = remaining[(i + 1) % remaining.length]!;
      const a = points[i0]!;
      const b = points[i1]!;
      const c = points[i2]!;
      if (cross(a, b, c) * winding <= 0) continue;
      const blocked = remaining.some(
        (other) => other !== i0 && other !== i1 && other !== i2 && contains(a, b, c, points[other]!, winding),
      );
      if (blocked) continue;
      emit(i0, i1, i2);
      remaining.splice(i, 1);
      clipped = true;
      break;
    }
    // A self-intersecting outline has no ear left, and the rest is dropped.
    if (!clipped) return triangles;
  }
  emit(remaining[0]!, remaining[1]!, remaining[2]!);
  return triangles;
}

export type FillRule = 'nonzero' | 'evenodd';

/** Closed outlines that cover a region by a fill rule. Each contour closes back to its first point. */
export interface FillRegion {
  readonly contours: readonly (readonly FillPoint[])[];
  readonly rule: FillRule;
}

/** Two values closer than this along y are one band boundary. */
const BAND_EPS = 1e-7;

/** One non-horizontal outline edge, stored top to bottom. */
interface SweepEdge {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  /** +1 when the contour runs down along it, -1 when it runs up. */
  readonly winding: number;
  readonly region: number;
  /** The trapezoid whose left side this edge is in the band just swept, if any. */
  running: Trapezoid | null;
}

/** One covered stretch of a band, between two edges. Its x are those of the edges at the band's top and bottom. */
interface Span {
  readonly left: SweepEdge;
  readonly right: SweepEdge;
  readonly leftTop: number;
  readonly rightTop: number;
  readonly leftBottom: number;
  readonly rightBottom: number;
}

/** Spans of consecutive bands between the same two edges, merged into one trapezoid. */
interface Trapezoid {
  readonly left: SweepEdge;
  readonly right: SweepEdge;
  readonly top: number;
  bottom: number;
  readonly topOpen: boolean;
}

interface Band {
  readonly top: number;
  readonly bottom: number;
  readonly spans: readonly Span[];
}

function xAt(edge: SweepEdge, y: number): number {
  return edge.x0 + ((edge.x1 - edge.x0) * (y - edge.y0)) / (edge.y1 - edge.y0);
}

function collectEdges(regions: readonly FillRegion[]): SweepEdge[] {
  const edges: SweepEdge[] = [];
  regions.forEach((region, index) => {
    for (const contour of region.contours) {
      for (let i = 0; i < contour.length; i++) {
        const a = contour[i]!;
        const b = contour[(i + 1) % contour.length]!;
        if (!Number.isFinite(a[0] + a[1] + b[0] + b[1])) continue;
        // A horizontal edge never changes the winding of a band.
        if (Math.abs(a[1] - b[1]) <= BAND_EPS) continue;
        edges.push(
          a[1] < b[1]
            ? { x0: a[0], y0: a[1], x1: b[0], y1: b[1], winding: 1, region: index, running: null }
            : { x0: b[0], y0: b[1], x1: a[0], y1: a[1], winding: -1, region: index, running: null },
        );
      }
    }
  });
  return edges.sort((p, q) => p.y0 - q.y0);
}

/** The y of every vertex and of every crossing of two edges, sorted and without near duplicates. */
function bandBoundaries(edges: readonly SweepEdge[]): number[] {
  const ys: number[] = [];
  for (let i = 0; i < edges.length; i++) {
    const e = edges[i]!;
    ys.push(e.y0, e.y1);
    for (let j = i + 1; j < edges.length; j++) {
      const f = edges[j]!;
      if (f.y0 >= e.y1) break;
      if (Math.max(f.x0, f.x1) < Math.min(e.x0, e.x1) || Math.min(f.x0, f.x1) > Math.max(e.x0, e.x1)) continue;
      const top = Math.max(e.y0, f.y0);
      const bottom = Math.min(e.y1, f.y1);
      if (bottom - top <= BAND_EPS) continue;
      const startGap = xAt(e, top) - xAt(f, top);
      const endGap = xAt(e, bottom) - xAt(f, bottom);
      if (startGap * endGap >= 0) continue;
      const y = top + ((bottom - top) * startGap) / (startGap - endGap);
      if (y - top > BAND_EPS && bottom - y > BAND_EPS) ys.push(y);
    }
  }
  ys.sort((a, b) => a - b);
  const unique: number[] = [];
  for (const y of ys) {
    if (unique.length === 0 || y - unique.at(-1)! > BAND_EPS) unique.push(y);
  }
  return unique;
}

function insideByRule(winding: number, rule: FillRule): boolean {
  return rule === 'evenodd' ? (winding & 1) !== 0 : winding !== 0;
}

/** Whether the bottom of one span list and the top of the next share a stretch of x. */
function touches(x0: number, x1: number, spans: readonly Span[], side: 'top' | 'bottom'): boolean {
  return spans.some((span) => {
    const left = side === 'top' ? span.leftTop : span.leftBottom;
    const right = side === 'top' ? span.rightTop : span.rightBottom;
    return Math.min(x1, right) - Math.max(x0, left) > BAND_EPS;
  });
}

function sweepBands(regions: readonly FillRegion[]): Band[] {
  const edges = collectEdges(regions);
  const ys = bandBoundaries(edges);
  const windings = new Int32Array(regions.length);
  const bands: Band[] = [];
  // Edges across the current band, kept in x order. Crossings only happen at band boundaries, so
  // the order changes little between bands and an insertion sort is nearly linear.
  const active: SweepEdge[] = [];
  const activeX: number[] = [];
  let next = 0;
  for (let b = 0; b + 1 < ys.length; b++) {
    const top = ys[b]!;
    const bottom = ys[b + 1]!;
    const middle = (top + bottom) * 0.5;
    while (next < edges.length && edges[next]!.y0 <= middle) active.push(edges[next++]!);
    let kept = 0;
    for (const edge of active) {
      if (edge.y1 > middle) active[kept++] = edge;
    }
    active.length = kept;
    activeX.length = kept;
    for (let i = 0; i < kept; i++) {
      const edge = active[i]!;
      const x = xAt(edge, middle);
      let j = i;
      while (j > 0 && activeX[j - 1]! > x) {
        active[j] = active[j - 1]!;
        activeX[j] = activeX[j - 1]!;
        j--;
      }
      active[j] = edge;
      activeX[j] = x;
    }

    windings.fill(0);
    const spans: Span[] = [];
    let open: SweepEdge | null = null;
    for (const edge of active) {
      windings[edge.region]! += edge.winding;
      let inside = true;
      for (let r = 0; r < regions.length && inside; r++) inside = insideByRule(windings[r]!, regions[r]!.rule);
      if (inside && !open) {
        open = edge;
      } else if (!inside && open) {
        spans.push({
          left: open,
          right: edge,
          leftTop: xAt(open, top),
          rightTop: xAt(edge, top),
          leftBottom: xAt(open, bottom),
          rightBottom: xAt(edge, bottom),
        });
        open = null;
      }
    }
    if (spans.length > 0) bands.push({ top, bottom, spans });
  }
  return bands;
}

/**
 * Splits the intersection of `regions` into triangles. Unlike `triangulatePolygon` it takes several
 * contours per region, self-intersecting outlines and either fill rule. The region is cut into
 * horizontal bands at every vertex and crossing. Stretches of consecutive bands between the same
 * two edges become one trapezoid.
 * An edge is marked for anti-aliasing where the covered area ends.
 */
export function tessellateRegions(regions: readonly FillRegion[]): FillTriangle[] {
  if (regions.length === 0) return [];
  const triangles: FillTriangle[] = [];
  let open: Trapezoid[] = [];
  let previous: Band | null = null;
  const close = (trapezoid: Trapezoid, below: readonly Span[]): void => {
    const left = xAt(trapezoid.left, trapezoid.bottom);
    const right = xAt(trapezoid.right, trapezoid.bottom);
    emitTrapezoid(triangles, trapezoid, !touches(left, right, below, 'top'));
  };
  for (const band of sweepBands(regions)) {
    const contiguous = previous !== null && band.top - previous.bottom <= BAND_EPS;
    const above = contiguous ? previous!.spans : [];
    const next: Trapezoid[] = [];
    for (const span of band.spans) {
      const running = contiguous ? span.left.running : null;
      if (running && running.right === span.right && running.bottom === band.top) {
        running.bottom = band.bottom;
        next.push(running);
        continue;
      }
      const started: Trapezoid = {
        left: span.left,
        right: span.right,
        top: band.top,
        bottom: band.bottom,
        topOpen: !touches(span.leftTop, span.rightTop, above, 'bottom'),
      };
      span.left.running = started;
      next.push(started);
    }
    for (const trapezoid of open) {
      if (trapezoid.bottom !== band.bottom) close(trapezoid, contiguous ? band.spans : []);
    }
    open = next;
    previous = band;
  }
  for (const trapezoid of open) close(trapezoid, []);
  return triangles;
}

function emitTrapezoid(out: FillTriangle[], trapezoid: Trapezoid, bottomOpen: boolean): void {
  const { left, right, top, bottom } = trapezoid;
  const lt: FillPoint = [xAt(left, top), top];
  const rt: FillPoint = [xAt(right, top), top];
  const rb: FillPoint = [xAt(right, bottom), bottom];
  const lb: FillPoint = [xAt(left, bottom), bottom];
  const topWidth = rt[0] - lt[0];
  const bottomWidth = rb[0] - lb[0];
  // The diagonal lt-rb is a side of the trapezoid when the other triangle is empty.
  if (topWidth > BAND_EPS) {
    out.push({
      p0: lt,
      p1: rt,
      p2: rb,
      boundaryMask: 1 | (bottomWidth > BAND_EPS ? 0 : 2) | (trapezoid.topOpen ? 4 : 0),
    });
  }
  if (bottomWidth > BAND_EPS) {
    out.push({
      p0: lt,
      p1: rb,
      p2: lb,
      boundaryMask: (bottomOpen ? 1 : 0) | 2 | (topWidth > BAND_EPS ? 0 : 4),
    });
  }
}

/**
 * `GpuPainter` carries out `GuiPainter` calls as painter triangles for `GpuGuiRenderer`.
 *
 * Paths are kept in viewport space as polylines, with curves flattened at the target's pixel size.
 * A fill, a stroke, a picture and a line of text all become regions that `tessellateRegions` cuts,
 * together with the regions of every `clip()` in force, into triangles of one paint each.
 * The clip of the surface box itself comes from lowering, like the clip of any other command.
 *
 * Text is placed on an em box model: the alphabetic baseline lies 0.8 em below its top. The
 * rasterizer only measures advances, so `measureText` reports the ascent and descent of that box.
 */

import { isGpuImage } from '@periberri/render';
import type { GuiGradient, GuiPainter, GuiPaintImage, GuiTextMetrics } from '../painter.ts';
import { parseColor, type ColorTuple, type FontWeight, type GuiGradientStop } from '../types.ts';
import { apply, invert, multiply, scaleOf, type Affine } from './affine.ts';
import type { Clip, GuiFont, LoweringResources, LoweringScratch } from './lowering.ts';
import { canvasSweep, dashPolylines, ellipsePoints, strokeOutlines, type LineCap, type LineJoin, type Polyline } from './pathGeometry.ts';
import { PAINT_KIND } from './shaders.ts';
import { tessellateRegions, type FillPoint, type FillRegion, type FillRule } from './tessellation.ts';
import { textRasterScale } from './textRasterizer.ts';

type TextAlign = GuiPainter['textAlign'];
type TextBaseline = GuiPainter['textBaseline'];

/** Largest distance in target pixels that a flattened curve may stray from the true one. */
const CURVE_TOLERANCE_PX = 0.25;
const MITER_LIMIT = 10;
const DEFAULT_FONT = '10px sans-serif';
/** From the middle of the em box to the alphabetic baseline, in em. */
const ALPHABETIC_BELOW_MIDDLE = 0.3;
/** From the middle of the em box to the hanging baseline, in em. */
const HANGING_ABOVE_MIDDLE = 0.34;

/** A gradient from `createLinearGradient` or `createRadialGradient`, in the painter's space. */
class PainterGradient implements GuiGradient {
  readonly stops: GuiGradientStop[] = [];

  constructor(
    readonly kind: 'linear' | 'radial',
    /** Linear: x0 y0 x1 y1 0 0. Radial: x0 y0 r0 x1 y1 r1. */
    readonly params: readonly [number, number, number, number, number, number],
  ) {}

  addColorStop(offset: number, color: string): void {
    if (!(offset >= 0 && offset <= 1)) throw new RangeError(`addColorStop: offset ${offset} is outside 0..1`);
    this.stops.push({ offset, color: parseColor(color) });
  }
}

type PaintStyle = string | PainterGradient;

interface PainterState {
  transform: Affine;
  /** Regions of the `clip()` calls in force, in viewport space. */
  clips: FillRegion[];
  fillStyle: PaintStyle;
  strokeStyle: PaintStyle;
  globalAlpha: number;
  lineWidth: number;
  lineCap: LineCap;
  lineJoin: LineJoin;
  lineDash: number[];
  font: string;
  parsedFont: GuiFont;
  textAlign: TextAlign;
  textBaseline: TextBaseline;
}

/** One paint for a run of triangles. */
interface Paint {
  readonly kind: number;
  readonly texture: number;
  readonly color: ColorTuple;
  /** From the viewport to texture coordinates or to the painter's space. */
  readonly map: Affine;
  readonly gradient: readonly number[];
}

const NO_MAP: Affine = [0, 0, 0, 0, 0, 0];
const NO_GRADIENT = [0, 0, 0, 0, 0, 0] as const;

/** Reads a Canvas 2D `font` value, or returns null where a canvas would ignore it. */
export function parseCanvasFont(font: string): GuiFont | null {
  const match = /^(.*?)(\d*\.?\d+)(px|pt)(?:\s*\/\s*\S+)?\s+(\S.*)$/i.exec(font.trim());
  if (!match) return null;
  let weight: FontWeight = 'normal';
  let style: GuiFont['style'] = 'normal';
  for (const token of match[1]!.trim().split(/\s+/)) {
    const word = token.toLowerCase();
    if (word === 'italic' || word === 'oblique') style = 'italic';
    else if (word === 'bold') weight = 'bold';
    else if (/^[1-9]00$/.test(word)) weight = Number(word);
  }
  const size = Number(match[2]) * (match[3]!.toLowerCase() === 'pt' ? 4 / 3 : 1);
  return { family: match[4]!.trim(), size, weight, style, letterSpacing: 0, tabularNums: false };
}

/**
 * From the y of `fillText` to the middle of the em box.
 *
 * Written with `if` for the same reason as `evaluateSource` in `pkgs/core/src/input.ts`.
 */
function middleBelowAnchor(baseline: TextBaseline, size: number): number {
  if (baseline === 'top') return size * 0.5;
  if (baseline === 'hanging') return size * HANGING_ABOVE_MIDDLE;
  if (baseline === 'middle') return 0;
  if (baseline === 'alphabetic') return -size * ALPHABETIC_BELOW_MIDDLE;
  return -size * 0.5;
}

function rectContour(m: Affine, x: number, y: number, w: number, h: number): FillPoint[] {
  return [apply(m, x, y), apply(m, x + w, y), apply(m, x + w, y + h), apply(m, x, y + h)];
}

/** Corner radii of `roundRect` in the order top-left, top-right, bottom-right, bottom-left. */
function cornerRadii(radii: number | readonly number[] | undefined): [number, number, number, number] {
  const list = radii === undefined ? [0] : typeof radii === 'number' ? [radii] : radii;
  const [a = 0, b = a, c = a, d = b] = list;
  if (list.length === 3) return [a, b, c, b];
  return [a, b, c, d];
}

export class GpuPainter implements GuiPainter {
  private state: PainterState;
  private readonly saved: PainterState[] = [];
  private readonly subpaths: { points: FillPoint[]; closed: boolean }[] = [];

  /**
   * @param base Map from the painter's space to the viewport.
   * @param clip Clip of the surface, applied to every triangle in the shader.
   * @param alpha Starting `globalAlpha`, as a canvas surface sets it to the box's opacity.
   */
  constructor(
    private readonly scratch: LoweringScratch,
    private readonly resources: LoweringResources,
    private readonly pixelRatio: number,
    base: Affine,
    private readonly surfaceClip: Clip,
    alpha: number,
  ) {
    this.state = {
      transform: base,
      clips: [],
      fillStyle: '#000',
      strokeStyle: '#000',
      globalAlpha: Math.min(1, Math.max(0, alpha)),
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      lineDash: [],
      font: DEFAULT_FONT,
      parsedFont: parseCanvasFont(DEFAULT_FONT)!,
      textAlign: 'start',
      textBaseline: 'alphabetic',
    };
  }

  // State

  get fillStyle(): PaintStyle {
    return this.state.fillStyle;
  }

  set fillStyle(value: string | GuiGradient | object) {
    if (typeof value === 'string' || value instanceof PainterGradient) this.state.fillStyle = value;
  }

  get strokeStyle(): PaintStyle {
    return this.state.strokeStyle;
  }

  set strokeStyle(value: string | GuiGradient | object) {
    if (typeof value === 'string' || value instanceof PainterGradient) this.state.strokeStyle = value;
  }

  get globalAlpha(): number {
    return this.state.globalAlpha;
  }

  set globalAlpha(value: number) {
    if (Number.isFinite(value) && value >= 0 && value <= 1) this.state.globalAlpha = value;
  }

  get lineWidth(): number {
    return this.state.lineWidth;
  }

  set lineWidth(value: number) {
    if (Number.isFinite(value) && value > 0) this.state.lineWidth = value;
  }

  get lineCap(): LineCap {
    return this.state.lineCap;
  }

  set lineCap(value: LineCap) {
    this.state.lineCap = value;
  }

  get lineJoin(): LineJoin {
    return this.state.lineJoin;
  }

  set lineJoin(value: LineJoin) {
    this.state.lineJoin = value;
  }

  setLineDash(segments: number[]): void {
    if (segments.some((part) => !Number.isFinite(part) || part < 0)) return;
    this.state.lineDash = segments.length % 2 === 1 ? [...segments, ...segments] : [...segments];
  }

  get font(): string {
    return this.state.font;
  }

  set font(value: string) {
    const parsed = parseCanvasFont(value);
    if (!parsed) return;
    this.state.font = value;
    this.state.parsedFont = parsed;
  }

  get textAlign(): TextAlign {
    return this.state.textAlign;
  }

  set textAlign(value: TextAlign) {
    this.state.textAlign = value;
  }

  get textBaseline(): TextBaseline {
    return this.state.textBaseline;
  }

  set textBaseline(value: TextBaseline) {
    this.state.textBaseline = value;
  }

  save(): void {
    this.saved.push({ ...this.state, clips: [...this.state.clips], lineDash: [...this.state.lineDash] });
  }

  restore(): void {
    const state = this.saved.pop();
    if (state) this.state = state;
  }

  translate(x: number, y: number): void {
    this.state.transform = multiply(this.state.transform, [1, 0, 0, 1, x, y]);
  }

  rotate(angle: number): void {
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    this.state.transform = multiply(this.state.transform, [cos, sin, -sin, cos, 0, 0]);
  }

  scale(x: number, y: number): void {
    this.state.transform = multiply(this.state.transform, [x, 0, 0, y, 0, 0]);
  }

  // Paths

  /** Largest stray of a flattened curve, in the units of the current transform's space. */
  private get localTolerance(): number {
    const scale = scaleOf(this.state.transform) * this.pixelRatio;
    return scale > 0 ? CURVE_TOLERANCE_PX / scale : CURVE_TOLERANCE_PX;
  }

  private get current(): { points: FillPoint[]; closed: boolean } | undefined {
    return this.subpaths.at(-1);
  }

  private addPoint(point: FillPoint): void {
    const current = this.current;
    if (!current || current.closed) {
      this.subpaths.push({ points: [point], closed: false });
    } else {
      current.points.push(point);
    }
  }

  /** The last point of the path in the current transform's space, or null on an empty path. */
  private lastLocalPoint(): FillPoint | null {
    const last = this.current?.points.at(-1);
    const inverse = invert(this.state.transform);
    return last && inverse ? apply(inverse, last[0], last[1]) : null;
  }

  beginPath(): void {
    this.subpaths.length = 0;
  }

  moveTo(x: number, y: number): void {
    this.subpaths.push({ points: [apply(this.state.transform, x, y)], closed: false });
  }

  lineTo(x: number, y: number): void {
    this.addPoint(apply(this.state.transform, x, y));
  }

  closePath(): void {
    const current = this.current;
    if (!current || current.closed) return;
    current.closed = true;
    this.subpaths.push({ points: [current.points[0]!], closed: false });
  }

  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number, counterclockwise = false): void {
    this.ellipse(x, y, radius, radius, 0, startAngle, endAngle, counterclockwise);
  }

  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise = false,
  ): void {
    if (radiusX < 0 || radiusY < 0) throw new RangeError('ellipse: radii must not be negative');
    const sweep = canvasSweep(startAngle, endAngle, counterclockwise);
    const points = ellipsePoints(x, y, radiusX, radiusY, rotation, startAngle, sweep, this.localTolerance);
    for (const point of points) this.addPoint(apply(this.state.transform, point[0], point[1]));
  }

  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void {
    if (radius < 0) throw new RangeError('arcTo: radius must not be negative');
    const p0 = this.lastLocalPoint();
    if (!p0) {
      this.moveTo(x1, y1);
      return;
    }
    const ax = p0[0] - x1;
    const ay = p0[1] - y1;
    const bx = x2 - x1;
    const by = y2 - y1;
    const lengthA = Math.hypot(ax, ay);
    const lengthB = Math.hypot(bx, by);
    const cross = ax * by - ay * bx;
    if (radius === 0 || lengthA === 0 || lengthB === 0 || Math.abs(cross) < 1e-12 * lengthA * lengthB) {
      this.lineTo(x1, y1);
      return;
    }
    const cos = (ax * bx + ay * by) / (lengthA * lengthB);
    const halfAngle = Math.acos(Math.min(1, Math.max(-1, cos))) * 0.5;
    const reach = radius / Math.tan(halfAngle);
    const t0: FillPoint = [x1 + (ax / lengthA) * reach, y1 + (ay / lengthA) * reach];
    const t1: FillPoint = [x1 + (bx / lengthB) * reach, y1 + (by / lengthB) * reach];
    const bisectX = ax / lengthA + bx / lengthB;
    const bisectY = ay / lengthA + by / lengthB;
    const bisectLength = Math.hypot(bisectX, bisectY);
    const centerDistance = radius / Math.sin(halfAngle);
    const cx = x1 + (bisectX / bisectLength) * centerDistance;
    const cy = y1 + (bisectY / bisectLength) * centerDistance;
    const start = Math.atan2(t0[1] - cy, t0[0] - cx);
    const end = Math.atan2(t1[1] - cy, t1[0] - cx);
    this.lineTo(t0[0], t0[1]);
    // The arc turns the way the corner does.
    this.arc(cx, cy, radius, start, end, cross > 0);
  }

  rect(x: number, y: number, w: number, h: number): void {
    this.subpaths.push({ points: rectContour(this.state.transform, x, y, w, h), closed: true });
    this.moveTo(x, y);
  }

  roundRect(x: number, y: number, w: number, h: number, radii?: number | readonly number[]): void {
    let r = cornerRadii(radii);
    if (r.some((value) => value < 0)) throw new RangeError('roundRect: radii must not be negative');
    // Canvas 2D lists the radii from the corner at (x, y), so a flipped rectangle mirrors them.
    if (w < 0) r = [r[1], r[0], r[3], r[2]];
    if (h < 0) r = [r[3], r[2], r[1], r[0]];
    const width = Math.abs(w);
    const height = Math.abs(h);
    const room = (side: number, a: number, b: number) => (a + b > 0 ? side / (a + b) : Infinity);
    // Canvas 2D shrinks every radius by one factor until no two neighbours overlap along a side.
    const fit = Math.min(1, room(width, r[0], r[1]), room(width, r[2], r[3]), room(height, r[0], r[3]), room(height, r[1], r[2]));
    const [tl, tr, br, bl] = r.map((value) => value * fit) as [number, number, number, number];
    const left = Math.min(x, x + w);
    const top = Math.min(y, y + h);
    const right = left + width;
    const bottom = top + height;
    const half = Math.PI / 2;
    // Corner point, radius and the angle its arc starts at, clockwise from the top right.
    const corners: [number, number, number, number][] = [
      [right, top, tr, -half],
      [right, bottom, br, 0],
      [left, bottom, bl, half],
      [left, top, tl, Math.PI],
    ];
    const local: FillPoint[] = [];
    for (const [cornerX, cornerY, radius, start] of corners) {
      if (radius <= 0) {
        local.push([cornerX, cornerY]);
        continue;
      }
      const cx = cornerX === right ? right - radius : left + radius;
      const cy = cornerY === bottom ? bottom - radius : top + radius;
      local.push(...ellipsePoints(cx, cy, radius, radius, 0, start, half, this.localTolerance));
    }
    this.subpaths.push({ points: local.map((p) => apply(this.state.transform, p[0], p[1])), closed: true });
    this.moveTo(x, y);
  }

  // Fills

  private closedContours(): FillPoint[][] {
    return this.subpaths.filter((path) => path.points.length >= 3).map((path) => path.points);
  }

  fill(fillRule: FillRule = 'nonzero'): void {
    this.fillContours(this.closedContours(), fillRule, this.state.fillStyle);
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    this.fillContours([rectContour(this.state.transform, x, y, w, h)], 'nonzero', this.state.fillStyle);
  }

  clip(): void {
    this.state.clips = [...this.state.clips, { contours: this.closedContours(), rule: 'nonzero' }];
  }

  stroke(): void {
    this.strokePolylines(this.subpaths);
  }

  strokeRect(x: number, y: number, w: number, h: number): void {
    this.strokePolylines([{ points: rectContour(this.state.transform, x, y, w, h), closed: true }]);
  }

  /** Strokes viewport-space lines in the current transform's space, as a canvas does. */
  private strokePolylines(lines: readonly Polyline[]): void {
    const transform = this.state.transform;
    const inverse = invert(transform);
    if (!inverse) return;
    let local: Polyline[] = lines.map((line) => ({
      points: line.points.map((p) => apply(inverse, p[0], p[1])),
      closed: line.closed,
    }));
    if (this.state.lineDash.length > 0) local = dashPolylines(local, this.state.lineDash);
    const pieces = strokeOutlines(local, {
      width: this.state.lineWidth,
      cap: this.state.lineCap,
      join: this.state.lineJoin,
      miterLimit: MITER_LIMIT,
      tolerance: this.localTolerance,
    });
    const contours = pieces.map((piece) => piece.map((p) => apply(transform, p[0], p[1])));
    this.fillContours(contours, 'nonzero', this.state.strokeStyle);
  }

  private fillContours(contours: readonly (readonly FillPoint[])[], rule: FillRule, style: PaintStyle): void {
    if (contours.length === 0) return;
    const paint = this.stylePaint(style);
    if (paint) this.emit([{ contours, rule }], paint);
  }

  private stylePaint(style: PaintStyle): Paint | null {
    const alpha = this.state.globalAlpha;
    if (typeof style === 'string') {
      const color = parseColor(style, [0, 0, 0, 1]);
      return { kind: PAINT_KIND.solid, texture: 0, color: [color[0], color[1], color[2], color[3] * alpha], map: NO_MAP, gradient: NO_GRADIENT };
    }
    const inverse = invert(this.state.transform);
    if (!inverse || style.stops.length === 0) return null;
    const p = style.params;
    if (style.kind === 'linear' ? p[0] === p[2] && p[1] === p[3] : p[0] === p[3] && p[1] === p[4] && p[2] === p[5]) {
      return null;
    }
    return {
      kind: style.kind === 'linear' ? PAINT_KIND.linearGradient : PAINT_KIND.radialGradient,
      texture: this.resources.gradientRamp({ kind: style.kind, angleDeg: 0, stops: style.stops }),
      color: [1, 1, 1, alpha],
      map: inverse,
      gradient: p,
    };
  }

  createLinearGradient(x0: number, y0: number, x1: number, y1: number): GuiGradient {
    return new PainterGradient('linear', [x0, y0, x1, y1, 0, 0]);
  }

  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): GuiGradient {
    if (r0 < 0 || r1 < 0) throw new RangeError('createRadialGradient: radii must not be negative');
    return new PainterGradient('radial', [x0, y0, r0, x1, y1, r1]);
  }

  // Output

  /** Cuts `regions` with the clips in force and writes the triangles in `paint`. */
  private emit(regions: readonly FillRegion[], paint: Paint): void {
    if (paint.color[3] <= 0) return;
    const triangles = tessellateRegions([...regions, ...this.state.clips]);
    for (const triangle of triangles) {
      const o = this.scratch.allocPaint(paint.texture);
      const f = this.scratch.paints.data;
      f.set(triangle.p0, o);
      f.set(triangle.p1, o + 2);
      f.set(triangle.p2, o + 4);
      f[o + 6] = triangle.boundaryMask;
      f[o + 7] = paint.kind;
      f.set(paint.color, o + 8);
      f.set(paint.map, o + 12);
      f.set(paint.gradient, o + 18);
      f[o + 24] = this.surfaceClip.cx;
      f[o + 25] = this.surfaceClip.cy;
      f[o + 26] = this.surfaceClip.hx;
      f[o + 27] = this.surfaceClip.hy;
      f[o + 28] = this.surfaceClip.radius;
    }
  }

  /**
   * Draws `texture` over the local rectangle `(x, y, w, h)`, with `toUv` mapping local points to
   * texture coordinates.
   */
  private emitTextured(kind: number, texture: number, color: ColorTuple, rect: readonly [number, number, number, number], toUv: Affine): void {
    const transform = this.state.transform;
    const inverse = invert(transform);
    if (!inverse || rect[2] <= 0 || rect[3] <= 0) return;
    this.emit([{ contours: [rectContour(transform, ...rect)], rule: 'nonzero' }], {
      kind,
      texture,
      color,
      map: multiply(toUv, inverse),
      gradient: NO_GRADIENT,
    });
  }

  // Pictures

  drawImage(image: GuiPaintImage, dx: number, dy: number): void;
  drawImage(image: GuiPaintImage, dx: number, dy: number, dw: number, dh: number): void;
  drawImage(
    image: GuiPaintImage,
    sx: number,
    sy: number,
    sw: number,
    sh: number,
    dx: number,
    dy: number,
    dw: number,
    dh: number,
  ): void;
  drawImage(image: GuiPaintImage, ...args: number[]): void {
    if (!isGpuImage(image)) {
      throw new TypeError('GpuPainter.drawImage needs a GpuImage, such as one from createGpuImage or a painted image');
    }
    const { width, height } = image;
    if (width <= 0 || height <= 0) return;
    const [sx, sy, sw, sh, dx, dy, dw, dh] =
      args.length === 2
        ? [0, 0, width, height, args[0]!, args[1]!, width, height]
        : args.length === 4
          ? [0, 0, width, height, args[0]!, args[1]!, args[2]!, args[3]!]
          : (args as [number, number, number, number, number, number, number, number]);
    if (sw === 0 || sh === 0 || dw === 0 || dh === 0) return;
    const scaleX = sw / dw / width;
    const scaleY = sh / dh / height;
    const toUv: Affine = [scaleX, 0, 0, scaleY, sx / width - dx * scaleX, sy / height - dy * scaleY];
    const rect = [Math.min(dx, dx + dw), Math.min(dy, dy + dh), Math.abs(dw), Math.abs(dh)] as const;
    this.emitTextured(PAINT_KIND.image, this.resources.imageTexture(image), [1, 1, 1, this.state.globalAlpha], rect, toUv);
  }

  // Text

  measureText(text: string): GuiTextMetrics {
    const font = this.state.parsedFont;
    const middle = middleBelowAnchor(this.state.textBaseline, font.size);
    return {
      width: this.resources.measureText(text, font),
      actualBoundingBoxAscent: font.size * 0.5 - middle,
      actualBoundingBoxDescent: font.size * 0.5 + middle,
    };
  }

  fillText(text: string, x: number, y: number, maxWidth?: number): void {
    this.drawText(text, x, y, maxWidth, 0, this.state.fillStyle);
  }

  strokeText(text: string, x: number, y: number, maxWidth?: number): void {
    this.drawText(text, x, y, maxWidth, this.state.lineWidth, this.state.strokeStyle);
  }

  private drawText(text: string, x: number, y: number, maxWidth: number | undefined, strokeWidth: number, style: PaintStyle): void {
    if (text.length === 0 || (maxWidth !== undefined && !(maxWidth > 0))) return;
    if (typeof style !== 'string') throw new TypeError('GpuPainter draws text in a colour, not a gradient');
    const font = this.state.parsedFont;
    const scale = textRasterScale(this.pixelRatio * scaleOf(this.state.transform));
    const color = parseColor(style, [0, 0, 0, 1]);
    // Only a fill keeps colour glyphs in their own colours; an outline takes the glyph shapes.
    const line = this.resources.textLine(text, font, scale, strokeWidth, 0, strokeWidth === 0 ? color : null);
    if (!line) return;
    const squeeze = maxWidth !== undefined && line.advance > maxWidth ? maxWidth / line.advance : 1;
    const advance = line.advance * squeeze;
    const align = this.state.textAlign;
    const pen = align === 'center' ? x - advance * 0.5 : align === 'right' || align === 'end' ? x - advance : x;
    const middle = y + middleBelowAnchor(this.state.textBaseline, font.size);
    const left = pen + line.left * squeeze;
    const top = middle + line.top;
    const width = line.width * squeeze;
    const toUv: Affine = [1 / width, 0, 0, 1 / line.height, -left / width, -top / line.height];
    const alpha = color[3] * this.state.globalAlpha;
    const rgba = line.format === 'rgba';
    this.emitTextured(
      rgba ? PAINT_KIND.image : PAINT_KIND.glyph,
      line.texture,
      // The colour of an rgba line is in its texels already, and only its alpha is left to apply.
      rgba ? [1, 1, 1, alpha] : [color[0], color[1], color[2], alpha],
      [left, top, width, line.height],
      toUv,
    );
  }
}

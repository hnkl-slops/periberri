/**
 * Text rasterization for `GpuGuiRenderer`, and its Canvas 2D implementation for browsers.
 */

import { nativeTextRasterizer } from '../native.ts';
import type { ColorTuple } from '../types.ts';
import type { GuiFont } from './lowering.ts';

/** One rasterized line of text. Offsets and `advance` are in layout units; the bitmap is in pixels. */
export interface GuiTextBitmap {
  /**
   * `coverage` has one byte per pixel, to be tinted with the text colour. `rgba` has four bytes per
   * pixel of straight-alpha sRGB, drawn as it is: a line with colour glyphs such as emoji comes back
   * this way, with its other glyphs already painted in the fill colour.
   */
  readonly format: 'coverage' | 'rgba';
  /** Row by row. */
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
  /** From the pen position to the left edge of the bitmap. */
  readonly left: number;
  /** From the middle line of the text to the top edge of the bitmap. */
  readonly top: number;
  readonly advance: number;
}

/** Platform source of glyph coverage. A `GpuDevice` cannot shape or rasterize fonts by itself. */
export interface GuiTextRasterizer {
  measure(text: string, font: GuiFont): number;
  /**
   * Rasterizes one line at `scale` pixels per layout unit. `strokeWidth` 0 fills the glyphs, and a
   * positive one outlines them. `blur` softens the result like a Canvas 2D `shadowBlur`.
   * `fill` is the colour of a fill with `strokeWidth` and `blur` 0, and such a line may come back as
   * `rgba`. `null` asks for the shape of the glyphs only, as outlines and shadows need, and always
   * comes back as `coverage`.
   */
  rasterize(
    text: string,
    font: GuiFont,
    scale: number,
    strokeWidth: number,
    blur: number,
    fill: ColorTuple | null,
  ): GuiTextBitmap | null;
}

/** Rasterized text is cached per scale, so the scale moves in steps. */
const TEXT_SCALE_STEP = 0.25;
const MAX_TEXT_SCALE = 4;

/** The pixels per layout unit to rasterize text at, for `wanted` target pixels per layout unit. */
export function textRasterScale(wanted: number): number {
  return Math.min(MAX_TEXT_SCALE, Math.max(TEXT_SCALE_STEP, Math.ceil(wanted / TEXT_SCALE_STEP) * TEXT_SCALE_STEP));
}

type TextContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Far enough that the text itself lands outside the canvas and only its shadow is kept. */
const SHADOW_SHIFT = 100000;

/**
 * How far a channel of an opaque pixel may move between two paints before it counts as plain
 * glyph. A plain glyph moves by at least 128 in every channel; a colour glyph does not move.
 */
const COLOR_GLYPH_TOLERANCE = 24;

/**
 * True when an opaque pixel keeps its colour between two paints of the line in fill colours far
 * apart. Only a colour glyph does that, whatever the fill colour is.
 */
function hasColorGlyph(painted: Uint8ClampedArray, repainted: Uint8ClampedArray): boolean {
  for (let i = 0; i < painted.length; i += 4) {
    if (painted[i + 3]! < 255) continue;
    if (
      Math.abs(painted[i]! - repainted[i]!) <= COLOR_GLYPH_TOLERANCE &&
      Math.abs(painted[i + 1]! - repainted[i + 1]!) <= COLOR_GLYPH_TOLERANCE &&
      Math.abs(painted[i + 2]! - repainted[i + 2]!) <= COLOR_GLYPH_TOLERANCE
    ) {
      return true;
    }
  }
  return false;
}

/** Rasterizes with the browser's own text stack. */
export class CanvasTextRasterizer implements GuiTextRasterizer {
  private readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  private readonly ctx: TextContext;

  constructor() {
    this.canvas =
      typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(1, 1) : document.createElement('canvas');
    const ctx = this.canvas.getContext('2d', { willReadFrequently: true }) as TextContext | null;
    if (!ctx) throw new Error('CanvasTextRasterizer needs a Canvas 2D context');
    this.ctx = ctx;
  }

  private applyFont(font: GuiFont): void {
    const style = font.style === 'normal' ? '' : `${font.style} `;
    const weight = font.weight === 'normal' ? '' : `${font.weight} `;
    this.ctx.font = `${style}${weight}${font.size}px ${font.family}`;
    this.ctx.letterSpacing = `${font.letterSpacing}px`;
    this.ctx.textBaseline = 'middle';
    this.ctx.textAlign = 'left';
  }

  measure(text: string, font: GuiFont): number {
    this.applyFont(font);
    return this.ctx.measureText(text).width;
  }

  rasterize(
    text: string,
    font: GuiFont,
    scale: number,
    strokeWidth: number,
    blur: number,
    fill: ColorTuple | null,
  ): GuiTextBitmap | null {
    const advance = this.measure(text, font);
    // Room for italic overhang, the outline and the blur on every side.
    const margin = Math.ceil(font.size * 0.3 + strokeWidth + blur * 2 + 2);
    const boxHeight = Math.ceil(font.size * 1.6) + margin * 2;
    const width = Math.ceil((advance + margin * 2) * scale);
    const height = Math.ceil(boxHeight * scale);
    if (width <= 0 || height <= 0) return null;
    const placement = { width, height, left: -margin, top: -boxHeight * 0.5, advance };

    const paint = (color: readonly number[]): Uint8ClampedArray => {
      // Resizing also resets the context state.
      this.canvas.width = width;
      this.canvas.height = height;
      const ctx = this.ctx;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      this.applyFont(font);
      const style = `rgb(${color.join(' ')})`;
      ctx.fillStyle = style;
      ctx.strokeStyle = style;
      ctx.lineWidth = strokeWidth;
      ctx.lineJoin = 'round';
      let x = margin;
      if (blur > 0) {
        ctx.shadowColor = style;
        ctx.shadowBlur = blur * scale;
        ctx.shadowOffsetX = SHADOW_SHIFT;
        x -= SHADOW_SHIFT / scale;
      }
      if (strokeWidth > 0) {
        ctx.strokeText(text, x, boxHeight * 0.5);
      } else {
        ctx.fillText(text, x, boxHeight * 0.5);
      }
      return ctx.getImageData(0, 0, width, height).data;
    };

    const toByte = (channel: number): number => Math.round(Math.min(1, Math.max(0, channel)) * 255);
    const color = fill ? [toByte(fill[0]), toByte(fill[1]), toByte(fill[2])] : [255, 255, 255];
    const painted = paint(color);
    if (fill && hasColorGlyph(painted, paint(color.map((channel) => (channel > 127 ? 0 : 255))))) {
      // Transparent texels take the fill colour, so filtering at the glyph edges does not pull them toward black.
      for (let i = 0; i < painted.length; i += 4) {
        if (painted[i + 3] === 0) painted.set(color, i);
      }
      return { format: 'rgba', data: new Uint8Array(painted.buffer, painted.byteOffset, painted.byteLength), ...placement };
    }
    const data = new Uint8Array(width * height);
    for (let i = 0; i < data.length; i++) data[i] = painted[i * 4 + 3]!;
    return { format: 'coverage', data, ...placement };
  }
}

/** The rasterizer of the platform the program runs on, or null where there is none. */
export function defaultTextRasterizer(): GuiTextRasterizer | null {
  const native = nativeTextRasterizer();
  if (native) return native;
  return typeof OffscreenCanvas === 'function' || typeof document !== 'undefined' ? new CanvasTextRasterizer() : null;
}

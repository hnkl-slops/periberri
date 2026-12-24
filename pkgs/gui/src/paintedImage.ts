/**
 * Pictures painted ahead of time through a `GuiPainter`, kept between frames and drawn again with
 * `drawImage`. `GpuGuiRenderer.createPaintedImage` makes them for itself.
 */

import type { GuiPaintImage, GuiPainter } from './painter.ts';

/** A rectangle of a painted image, in its layout units. */
export interface GuiPaintRegion {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface GuiPaintOptions {
  /** Only this part of the picture changes. Defaults to the whole picture. */
  readonly region?: GuiPaintRegion;
  /** Makes the region transparent before painting. Without it the painting goes over what is there. */
  readonly clear?: boolean;
}

export interface GuiPaintedImage<Image extends GuiPaintImage = GuiPaintImage> {
  /** What `drawImage` draws. Its `width` and `height` are in pixels. */
  readonly image: Image;
  /** In layout units. The painter draws in these units. */
  readonly width: number;
  readonly height: number;
  /** Pixels per layout unit. */
  readonly pixelRatio: number;
  /** Runs `draw` with a painter whose state starts fresh, and keeps what it paints. */
  paint(draw: (painter: GuiPainter) => void, options?: GuiPaintOptions): void;
  /**
   * Frees the picture. It must not be painted or drawn afterwards, and a name registered for it
   * with a renderer's `registerTexture` must be unregistered by the caller.
   */
  destroy(): void;
}

/** The pixel size of a picture of `size` layout units, at least one pixel. */
export function paintedPixels(size: number, pixelRatio: number): number {
  return Math.max(1, Math.ceil(size * pixelRatio));
}

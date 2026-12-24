/**
 * The drawing calls a `Surface`'s `onPaint` and `GpuCanvas` offer. They are a subset of `CanvasRenderingContext2D`, which
 * `GpuGuiRenderer` runs on a `GpuDevice`.
 */

/** A picture `drawImage` can draw: a `GpuImage` of `@periberri/render`. Any other picture throws. */
export interface GuiPaintImage {
  readonly width: number;
  readonly height: number;
}

export interface GuiGradient {
  addColorStop(offset: number, color: string): void;
}

export interface GuiTextMetrics {
  readonly width: number;
  readonly actualBoundingBoxAscent: number;
  readonly actualBoundingBoxDescent: number;
}

export interface GuiPainter {
  // Paths
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number, counterclockwise?: boolean): void;
  arcTo(x1: number, y1: number, x2: number, y2: number, radius: number): void;
  ellipse(
    x: number,
    y: number,
    radiusX: number,
    radiusY: number,
    rotation: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  rect(x: number, y: number, w: number, h: number): void;
  roundRect(x: number, y: number, w: number, h: number, radii?: number | readonly number[]): void;
  closePath(): void;

  // Fills
  fill(fillRule?: 'nonzero' | 'evenodd'): void;
  stroke(): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  clip(): void;
  // A setter that takes a gradient can be read back as anything; `CanvasPattern` is never set by a painter.
  fillStyle: string | GuiGradient | object;
  strokeStyle: string | GuiGradient | object;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): GuiGradient;
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): GuiGradient;
  globalAlpha: number;

  // Lines
  lineWidth: number;
  lineCap: 'butt' | 'round' | 'square';
  lineJoin: 'miter' | 'round' | 'bevel';
  setLineDash(segments: number[]): void;

  // Transforms
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
  scale(x: number, y: number): void;

  // Text
  font: string;
  textAlign: 'start' | 'end' | 'left' | 'right' | 'center';
  textBaseline: 'top' | 'hanging' | 'middle' | 'alphabetic' | 'ideographic' | 'bottom';
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  strokeText(text: string, x: number, y: number, maxWidth?: number): void;
  measureText(text: string): GuiTextMetrics;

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
}

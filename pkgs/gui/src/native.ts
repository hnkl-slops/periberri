/**
 * The native side of the GUI in a PerryTS build: the bindings of `native/periberri-gui`, and the
 * text rasterizer built on them.
 */

import type { GuiFont } from './gpu/lowering.ts';
import type { ColorTuple } from './types.ts';
import type { GuiTextBitmap, GuiTextRasterizer } from './gpu/textRasterizer.ts';

/**
 * C-ABI functions of `native/periberri-gui`. Byte spans are `Uint8Array` because Perry passes them
 * to Rust as `(*const u8, usize)` without copying.
 */
export interface NativeGuiBindings {
  /**
   * Solves a layout spec. Returns 0 after writing the boxes to `out`, or the number of text sizes
   * it wrote to `out` because `measures` did not list them.
   */
  periberri_gui_layout(
    spec: Uint8Array,
    nodeCount: number,
    viewportWidth: number,
    viewportHeight: number,
    measures: Uint8Array,
    out: Uint8Array,
  ): number;
  periberri_gui_text_measure(request: Uint8Array): number;
  /**
   * Returns the byte length of the bitmap that `periberri_gui_text_bitmap` then copies out. Writes
   * width, height, left, top, advance and bytes per pixel to `info` as `f32`.
   */
  periberri_gui_text_rasterize(request: Uint8Array, info: Uint8Array): number;
  periberri_gui_text_bitmap(out: Uint8Array): void;
  /** Adds the fonts of a `.ttf` or `.otf` file to those of the system. Returns how many it had. */
  periberri_gui_add_font(file: Uint8Array): number;
}

const textEncoder = new TextEncoder();

function encodeRequest(text: string, font: GuiFont, extra: object): Uint8Array {
  const weight = font.weight === 'normal' ? 400 : font.weight === 'bold' ? 700 : font.weight;
  return textEncoder.encode(
    JSON.stringify({
      text,
      family: font.family,
      size: font.size,
      weight,
      italic: font.style === 'italic',
      letterSpacing: font.letterSpacing,
      ...extra,
    }),
  );
}

/** Rasterizes with the fonts of the system and of the game through `native/periberri-gui`. `tabularNums` is not applied. */
class NativeTextRasterizer implements GuiTextRasterizer {
  private readonly info = new Float32Array(6);

  constructor(private readonly bindings: NativeGuiBindings) {}

  measure(text: string, font: GuiFont): number {
    return this.bindings.periberri_gui_text_measure(encodeRequest(text, font, {}));
  }

  rasterize(
    text: string,
    font: GuiFont,
    scale: number,
    strokeWidth: number,
    blur: number,
    fill: ColorTuple | null,
  ): GuiTextBitmap | null {
    const byteLength = this.bindings.periberri_gui_text_rasterize(
      encodeRequest(text, font, { scale, strokeWidth, blur, ...(fill && { fill: fill.slice(0, 3) }) }),
      new Uint8Array(this.info.buffer),
    );
    if (byteLength === 0) return null;
    const data = new Uint8Array(byteLength);
    this.bindings.periberri_gui_text_bitmap(data);
    const [width, height, left, top, advance, bytesPerPixel] = this.info;
    return {
      format: bytesPerPixel === 4 ? 'rgba' : 'coverage',
      data,
      width: width!,
      height: height!,
      left: left!,
      top: top!,
      advance: advance!,
    };
  }
}

let installed: { readonly bindings: NativeGuiBindings; readonly textRasterizer: GuiTextRasterizer } | null = null;

/**
 * Makes layout and text use `native/periberri-gui`. The program that opens the native window calls
 * this before the game builds any GUI.
 */
export function installNativeGui(bindings: NativeGuiBindings): void {
  installed = { bindings, textRasterizer: new NativeTextRasterizer(bindings) };
}

/** The installed bindings, for the native Yoga solver. */
export function requireNativeGui(): NativeGuiBindings {
  if (!installed) throw new Error('installNativeGui() has not been called');
  return installed.bindings;
}

/** Adds a font file to those that native text is drawn with. Returns false outside a native build. */
export function addNativeFont(file: Uint8Array): boolean {
  if (!installed) return false;
  if (installed.bindings.periberri_gui_add_font(file) === 0) throw new Error('It holds no font.');
  return true;
}

/** The native text rasterizer, or null outside a native build. */
export function nativeTextRasterizer(): GuiTextRasterizer | null {
  return installed?.textRasterizer ?? null;
}

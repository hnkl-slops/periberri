/**
 * Core types for `@periberri/gui`: declarative VNodes, Flexbox styles,
 * transforms, rich typography, gradients, vector & surface primitives,
 * laid-out node rectangles, and flat GPU/Canvas-ready `GuiDrawCommand`s.
 */

import type { KeyCode } from '@periberri/hal';
import type { GuiPainter } from './painter.ts';
import type { TextPieces } from './textPieces.ts';

export type ColorTuple = readonly [number, number, number, number];
export type ColorInput = ColorTuple | string;

export interface EdgeInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
}

export type EdgesInput =
  | number
  | {
      readonly top?: number;
      readonly right?: number;
      readonly bottom?: number;
      readonly left?: number;
    };

export type SizeValue = number | 'auto' | `${number}%`;
export type FlexDirection = 'row' | 'column';
export type AlignItems = 'start' | 'center' | 'end' | 'stretch';
export type JustifyContent =
  | 'start'
  | 'center'
  | 'end'
  | 'space-between'
  | 'space-around'
  | 'space-evenly';
export type PositionMode = 'relative' | 'absolute';
export type OverflowMode = 'visible' | 'hidden' | 'scroll';
export type TextAlign = 'left' | 'center' | 'right';
export type FocusDirection = 'up' | 'down' | 'left' | 'right';
export type FontWeight = number | 'normal' | 'bold';
export type FontStyle = 'normal' | 'italic';
export type PointerEventsMode = 'auto' | 'none';
export type VectorLineCap = 'butt' | 'round' | 'square';

export interface GuiShadowStyle {
  readonly color: ColorInput;
  readonly blur: number;
  readonly offsetX?: number;
  readonly offsetY?: number;
}

export interface GuiResolvedShadow {
  readonly color: ColorTuple;
  readonly blur: number;
  readonly offsetX: number;
  readonly offsetY: number;
}

export interface GuiTextStrokeStyle {
  readonly color: ColorInput;
  readonly width: number;
}

export interface GuiResolvedTextStroke {
  readonly color: ColorTuple;
  readonly width: number;
}

export interface GuiGradientStopInput {
  readonly offset: number;
  readonly color: ColorInput;
}

export interface GuiGradientStop {
  readonly offset: number;
  readonly color: ColorTuple;
}

export interface GuiGradientStyle {
  readonly kind: 'linear' | 'radial';
  /**
   * Outline of a radial gradient. `circle` (the default) reaches the farther pair of edges at offset 1, and `ellipse`
   * has the proportions of the box and reaches its corners, like a CSS `radial-gradient(ellipse at center)`.
   */
  readonly shape?: 'circle' | 'ellipse';
  readonly angleDeg?: number;
  readonly stops: readonly GuiGradientStopInput[];
}

/** Changes made to the picture under a box. */
export interface GuiBackdropFilter {
  /** Standard deviation of a Gaussian blur, in layout units. */
  readonly blur?: number;
  /** 1 leaves the colours as they are. */
  readonly saturate?: number;
  /** 1 leaves the colours as they are. */
  readonly contrast?: number;
}

/** Most `vec4f` values a `GuiShader` can pass to its WGSL. */
export const GUI_SHADER_MAX_PARAMS = 128;

/**
 * A WGSL fragment shader that paints a box. Only `GpuGuiRenderer` draws it.
 *
 * `code` defines the function the renderer calls for each pixel of the box:
 *
 * ```wgsl
 * fn shade(input: GuiShaderInput) -> vec4f
 * ```
 *
 * The renderer declares what the function receives:
 *
 * ```wgsl
 * struct GuiShaderInput {
 *   position: vec2f,  // from the top-left corner of the box, in layout units
 *   size: vec2f,      // of the box, in layout units
 *   pixelRatio: f32,  // target pixels per layout unit, with the scale of the box's transforms
 * }
 * @group(1) @binding(0) var<uniform> guiParams: array<vec4f, 128>;
 * ```
 *
 * `guiParams` holds `params` from its start, and zeros after it.
 *
 * `shade` can also read the picture behind the whole GUI, at any point given like `position`:
 *
 * ```wgsl
 * fn guiBackdrop(position: vec2f) -> vec4f
 * ```
 *
 * It is the picture `GpuGuiRenderer.setBackdrop` was given, without the GUI elements drawn before the
 * box. Past the edge of the viewport it repeats the edge. Without such a picture it is transparent.
 *
 * The result is a colour with its alpha multiplied in, in the space of the style colours. The
 * renderer multiplies it by the box's opacity and clip, and converts it for an sRGB target. It also
 * cuts the result to the box rounded by `borderRadius`, with an edge smoothed over a pixel. So
 * `shade` is also called up to one layout unit outside the box.
 *
 * The rest of the module is the renderer's, so `code` must not declare these names: `Frame`,
 * `frame`, `toClip`, `sdRoundRect`, `pixelSize`, `clipCoverage`, `encode`, `Instance`, `Varyings`,
 * `vertexMain`, `fragmentMain`, and names that start with `gui`. `sdRoundRect(p, halfSize, radius)`
 * is free to call.
 *
 * The renderer keeps one pipeline per distinct `code` for as long as it lives, so `code` should be a
 * constant and not a string built each frame.
 */
export interface GuiShader {
  readonly code: string;
  /**
   * At most `GUI_SHADER_MAX_PARAMS * 4` numbers. The renderer reads them each time it draws, so a
   * game can change them in place every frame.
   */
  readonly params?: Float32Array;
  /** Standard deviation of the Gaussian blur `guiBackdrop` has been through, in layout units. */
  readonly backdropBlur?: number;
}

/**
 * A `GuiShader` that redraws an element together with everything in it. The element is drawn into a
 * texture first, and `shade` reads that at any point given like `position`:
 *
 * ```wgsl
 * fn guiContent(position: vec2f) -> vec4f
 * ```
 *
 * The colour has its alpha multiplied in, as the result of `shade` does, so
 * `return guiContent(input.position);` draws the element unchanged. Where nothing was drawn it is
 * transparent. What lies outside the viewport is not drawn.
 *
 * `borderRadius` does not cut the result. The drawing and the result both reach `bleed` and one more
 * layout unit past the box, which keeps the smoothed edges of the box.
 *
 * The element's opacity and the clips around it apply to the result. `zIndex` in the element orders
 * only what is in it.
 */
export interface GuiFilter extends GuiShader {
  /** How far past the box the element's drawing and the result reach, in layout units. Defaults to 0. */
  readonly bleed?: number;
}

export interface GuiResolvedGradient {
  readonly kind: 'linear' | 'radial';
  readonly shape?: 'circle' | 'ellipse';
  readonly angleDeg: number;
  readonly stops: readonly GuiGradientStop[];
}

export type GuiVectorShape =
  | {
      readonly kind: 'arc';
      readonly cx: number;
      readonly cy: number;
      readonly radius: number;
      readonly startAngle: number;
      readonly endAngle: number;
      readonly counterClockwise?: boolean;
      readonly strokeColor?: ColorInput;
      readonly strokeWidth?: number;
      readonly fillColor?: ColorInput;
      readonly lineCap?: VectorLineCap;
    }
  | {
      readonly kind: 'line';
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
      readonly strokeColor: ColorInput;
      readonly strokeWidth?: number;
      readonly lineCap?: VectorLineCap;
      readonly dash?: readonly number[];
    }
  | {
      readonly kind: 'polygon';
      readonly points: readonly (readonly [number, number])[];
      readonly fillColor?: ColorInput;
      readonly strokeColor?: ColorInput;
      readonly strokeWidth?: number;
      readonly closed?: boolean;
    }
  | {
      readonly kind: 'circle';
      readonly cx: number;
      readonly cy: number;
      readonly r: number;
      readonly fillColor?: ColorInput;
      readonly strokeColor?: ColorInput;
      readonly strokeWidth?: number;
    };

export type SurfacePaintCallback = (
  ctx: GuiPainter,
  width: number,
  height: number,
  dpr: number,
) => void;

export interface GuiStyle {
  readonly direction?: FlexDirection;
  readonly padding?: EdgesInput;
  readonly margin?: EdgesInput;
  readonly gap?: number;
  readonly width?: SizeValue;
  readonly height?: SizeValue;
  readonly minWidth?: number;
  readonly maxWidth?: number;
  readonly minHeight?: number;
  readonly maxHeight?: number;
  readonly flexGrow?: number;
  readonly flexShrink?: number;
  readonly alignItems?: AlignItems;
  readonly justifyContent?: JustifyContent;
  readonly position?: PositionMode;
  readonly top?: SizeValue;
  readonly left?: SizeValue;
  readonly right?: SizeValue;
  readonly bottom?: SizeValue;
  readonly anchorX?: number;
  readonly anchorY?: number;
  readonly translateX?: number;
  readonly translateY?: number;
  readonly scale?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly rotation?: number;
  readonly transformOrigin?: readonly [number, number];
  readonly zIndex?: number;
  readonly opacity?: number;
  readonly backgroundColor?: ColorInput;
  readonly backgroundGradient?: GuiGradientStyle;
  /** Filters the picture behind the whole GUI within the box, where the render target knows that picture. */
  readonly backdropFilter?: GuiBackdropFilter;
  /** Paints the box over its background and under its border and children. */
  readonly shader?: GuiShader;
  /** Redraws the element, with its children, through a shader. */
  readonly filter?: GuiFilter;
  readonly boxShadow?: GuiShadowStyle;
  readonly borderColor?: ColorInput;
  readonly borderWidth?: number;
  readonly borderRadius?: number;
  readonly overflow?: OverflowMode;
  /** Shows how far a scrolling box is scrolled, by a thumb in this color along its right edge while its content does not fit. */
  readonly scrollbarColor?: ColorInput;
  readonly pointerEvents?: PointerEventsMode;
  readonly color?: ColorInput;
  readonly fontSize?: number;
  readonly lineHeight?: number;
  readonly textAlign?: TextAlign;
  readonly fontFamily?: string;
  readonly fontWeight?: FontWeight;
  readonly fontStyle?: FontStyle;
  readonly letterSpacing?: number;
  readonly tabularNums?: boolean;
  readonly nowrap?: boolean;
  readonly textShadow?: GuiShadowStyle;
  readonly textStroke?: GuiTextStrokeStyle;
}

export interface LayoutRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GuiPointerEvent {
  readonly x: number;
  readonly y: number;
  readonly localX: number;
  readonly localY: number;
  readonly nodeId: string;
}

export interface GuiWheelEvent extends GuiPointerEvent {
  /** How far the node is scrolled, and how far it can be. Both are 0 for a node that does not scroll. */
  readonly scrollY: number;
  readonly maxScrollY: number;
}

export interface GuiPointerButtonEvent extends GuiPointerEvent {
  readonly button: number;
}

export type HostNodeType =
  | 'box'
  | 'text'
  | 'sprite'
  | 'nineSlice'
  | 'clip'
  | 'vector'
  | 'surface';

/** A part of a text that a tag of the game moves. `textTags` of `parseInlineMarkup` in `@periberri/dialogue` fits. */
export interface GuiTextTagSpan {
  readonly name: string;
  readonly args: readonly { readonly name: string; readonly value: number | string | boolean }[];
  /** Code points of the text, without the end. */
  readonly start: number;
  readonly end: number;
}

/** A part of one line that is drawn on its own. Lengths are measured from the top left corner of the text. */
export interface GuiTextPiece {
  readonly text: string;
  /** The left edge, and the middle line. */
  readonly x: number;
  readonly y: number;
  /** What `angle` turns it around, on the middle line. */
  readonly centerX: number;
  readonly offsetX: number;
  readonly offsetY: number;
  /** Clockwise, in radians. */
  readonly angle: number;
}

export interface HostNodeProps {
  readonly key?: string | number | null;
  readonly id?: string;
  readonly style?: GuiStyle;
  readonly focusable?: boolean;
  readonly interactive?: boolean;
  readonly disabled?: boolean;
  readonly tabIndex?: number;
  readonly text?: string;
  /** Draws the text in pieces. */
  readonly pieces?: TextPieces;
  readonly texture?: string;
  readonly slices?: readonly [number, number, number, number];
  readonly tint?: ColorInput;
  readonly scrollY?: number;
  readonly shapes?: readonly GuiVectorShape[];
  readonly onPaint?: SurfacePaintCallback;
  readonly paintKey?: unknown;
  readonly imageSource?: unknown;
  readonly borderRadius?: number;
  readonly onClick?: (event?: GuiPointerEvent) => void;
  readonly onPointerDown?: (event: GuiPointerButtonEvent) => void;
  readonly onPointerMove?: (event: GuiPointerEvent) => void;
  readonly onPointerUp?: (event: GuiPointerButtonEvent) => void;
  readonly onWheel?: (deltaY: number, event: GuiWheelEvent) => void;
  readonly onFocus?: () => void;
  readonly onBlur?: () => void;
  readonly onHover?: (hovered: boolean) => void;
  /** Makes the node a text field, which gets what is typed while it has the focus. */
  readonly textField?: TextFieldHandlers;
  /** Marks the caret inside of a text field, where an IME shows its list of candidates. */
  readonly isCaret?: boolean;
  readonly children?: GuiChild;
}

export interface TextFieldHandlers {
  readonly kind: 'text' | 'number';
  readonly onText: (text: string) => void;
  /** Gets what an IME is composing, and an empty text once that is over. */
  readonly onCompose: (text: string) => void;
  readonly onKey: (code: KeyCode) => void;
}

export type ComponentFunction<P = Record<string, unknown>> = (props: P) => GuiChild;

export const FRAGMENT_SYMBOL: unique symbol = Symbol.for('periberri.gui.Fragment') as never;

/** Where a JSX element is written. Only builds for development have it. */
export interface JsxSource {
  readonly fileName: string;
  readonly lineNumber: number;
  readonly columnNumber: number;
}

export interface VNode<P = Record<string, unknown>> {
  readonly type: HostNodeType | ComponentFunction<P> | typeof FRAGMENT_SYMBOL;
  readonly props: P;
  readonly key: string | number | null;
  readonly source?: JsxSource;
}

export type GuiChild =
  | VNode<any>
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly GuiChild[];

export interface LayoutNode {
  readonly id: string;
  readonly hostType: HostNodeType;
  readonly style: GuiStyle;
  readonly props: HostNodeProps;
  readonly rect: LayoutRect;
  readonly children: LayoutNode[];
  parent: LayoutNode | null;
  /** The JSX that made it, from the innermost, in builds for development. */
  readonly sources?: readonly JsxSource[];
  effectiveOpacity: number;
  effectiveZIndex: number;
  scrollY: number;
  maxScrollY: number;
}

export type GuiDrawCommand =
  | {
      readonly kind: 'rect';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly color: ColorTuple;
      readonly borderRadius: number;
      readonly borderColor?: ColorTuple;
      readonly borderWidth?: number;
      readonly backgroundGradient?: GuiResolvedGradient;
      readonly backdropFilter?: GuiBackdropFilter;
      readonly boxShadow?: GuiResolvedShadow;
      readonly opacity: number;
      readonly zIndex: number;
      readonly nodeId?: string;
    }
  | {
      readonly kind: 'nineSlice';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly texture: string;
      readonly slices: readonly [number, number, number, number];
      readonly tint: ColorTuple;
      readonly opacity: number;
      readonly zIndex: number;
      readonly nodeId?: string;
    }
  | {
      readonly kind: 'sprite';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly texture: string;
      readonly tint: ColorTuple;
      readonly opacity: number;
      readonly zIndex: number;
      readonly nodeId?: string;
    }
  | {
      readonly kind: 'text';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly text: string;
      /** Drawn in place of `text`, which is what they say together. They move without a new command. */
      readonly pieces?: readonly GuiTextPiece[];
      readonly fontSize: number;
      readonly lineHeight: number;
      readonly color: ColorTuple;
      readonly align: TextAlign;
      readonly fontFamily?: string;
      readonly fontWeight?: FontWeight;
      readonly fontStyle?: FontStyle;
      readonly letterSpacing?: number;
      readonly tabularNums?: boolean;
      readonly nowrap?: boolean;
      readonly textShadow?: GuiResolvedShadow;
      readonly textStroke?: GuiResolvedTextStroke;
      readonly opacity: number;
      readonly zIndex: number;
      readonly nodeId?: string;
    }
  | {
      readonly kind: 'vector';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly shapes: readonly GuiVectorShape[];
      readonly opacity: number;
      readonly zIndex: number;
      readonly nodeId?: string;
    }
  | {
      readonly kind: 'surface';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly borderRadius: number;
      readonly onPaint?: SurfacePaintCallback;
      /** See `SurfaceProps.paintKey`. */
      readonly paintKey?: unknown;
      readonly imageSource?: unknown;
      readonly opacity: number;
      readonly zIndex: number;
      readonly nodeId?: string;
    }
  | {
      readonly kind: 'shader';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly borderRadius: number;
      readonly shader: GuiShader;
      readonly opacity: number;
      readonly zIndex: number;
      readonly nodeId?: string;
    }
  | {
      readonly kind: 'filter';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly filter: GuiFilter;
      /** What the filter reads, drawn in the same coordinates as the commands around it. */
      readonly content: readonly GuiDrawCommand[];
      readonly opacity: number;
      readonly zIndex: number;
      readonly nodeId?: string;
    }
  | {
      readonly kind: 'clipPush';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly borderRadius?: number;
      readonly zIndex: number;
    }
  | {
      readonly kind: 'clipPop';
      readonly zIndex: number;
    }
  | {
      readonly kind: 'transformPush';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly translateX: number;
      readonly translateY: number;
      readonly scaleX: number;
      readonly scaleY: number;
      readonly rotation: number;
      readonly transformOrigin: readonly [number, number];
      readonly zIndex: number;
      readonly nodeId?: string;
    }
  | {
      readonly kind: 'transformPop';
      readonly zIndex: number;
      readonly nodeId?: string;
    };

/**
 * Structural render target interface so `GpuGuiRenderer` or headless tests can consume `@periberri/gui` draw commands without tight package coupling.
 */
export interface GuiRenderTarget {
  submitGuiCommands(
    commands: readonly GuiDrawCommand[],
    viewportWidth: number,
    viewportHeight: number,
  ): void;
}

export function normalizeEdges(edges: EdgesInput | undefined): EdgeInsets {
  if (edges === undefined) {
    return { top: 0, right: 0, bottom: 0, left: 0 };
  }
  if (typeof edges === 'number') {
    return { top: edges, right: edges, bottom: edges, left: edges };
  }
  return {
    top: edges.top ?? 0,
    right: edges.right ?? 0,
    bottom: edges.bottom ?? 0,
    left: edges.left ?? 0,
  };
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function parseRgbChannel(token: string): number | null {
  const trimmed = token.trim();
  if (trimmed.endsWith('%')) {
    const pct = Number(trimmed.slice(0, -1));
    return Number.isFinite(pct) ? clamp01(pct / 100) : null;
  }
  const num = Number(trimmed);
  return Number.isFinite(num) ? clamp01(num / 255) : null;
}

function parseAlphaChannel(token: string): number | null {
  const trimmed = token.trim();
  if (trimmed.endsWith('%')) {
    const pct = Number(trimmed.slice(0, -1));
    return Number.isFinite(pct) ? clamp01(pct / 100) : null;
  }
  const num = Number(trimmed);
  return Number.isFinite(num) ? clamp01(num) : null;
}

export function parseColor(
  input: ColorInput | undefined,
  fallback: ColorTuple = [1, 1, 1, 1],
): ColorTuple {
  if (input === undefined) return fallback;
  if (Array.isArray(input)) {
    return [input[0] ?? 1, input[1] ?? 1, input[2] ?? 1, input[3] ?? 1];
  }
  const s = (input as string).trim();
  if (s === 'transparent') return [0, 0, 0, 0];
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 3) {
      const r = parseInt(hex[0]! + hex[0]!, 16) / 255;
      const g = parseInt(hex[1]! + hex[1]!, 16) / 255;
      const b = parseInt(hex[2]! + hex[2]!, 16) / 255;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [r, g, b, 1];
      }
    }
    if (hex.length === 4) {
      const r = parseInt(hex[0]! + hex[0]!, 16) / 255;
      const g = parseInt(hex[1]! + hex[1]!, 16) / 255;
      const b = parseInt(hex[2]! + hex[2]!, 16) / 255;
      const a = parseInt(hex[3]! + hex[3]!, 16) / 255;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
        return [r, g, b, a];
      }
    }
    if (hex.length === 6) {
      const r = parseInt(hex.slice(0, 2), 16) / 255;
      const g = parseInt(hex.slice(2, 4), 16) / 255;
      const b = parseInt(hex.slice(4, 6), 16) / 255;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [r, g, b, 1];
      }
    }
    if (hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16) / 255;
      const g = parseInt(hex.slice(2, 4), 16) / 255;
      const b = parseInt(hex.slice(4, 6), 16) / 255;
      const a = parseInt(hex.slice(6, 8), 16) / 255;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
        return [r, g, b, a];
      }
    }
  }

  const fnMatch = /^rgba?\(\s*(.+?)\s*\)$/i.exec(s);
  if (fnMatch) {
    const inner = fnMatch[1]!;
    if (inner.includes(',')) {
      const parts = inner.split(',');
      if (parts.length === 3 || parts.length === 4) {
        const r = parseRgbChannel(parts[0]!);
        const g = parseRgbChannel(parts[1]!);
        const b = parseRgbChannel(parts[2]!);
        const a = parts.length === 4 ? parseAlphaChannel(parts[3]!) : 1;
        if (r !== null && g !== null && b !== null && a !== null) {
          return [r, g, b, a];
        }
      }
    } else {
      // Modern CSS Color 4 syntax: rgb(255 255 255 / 0.85) or rgb(255 255 255)
      const slashIdx = inner.indexOf('/');
      const rgbPart = slashIdx >= 0 ? inner.slice(0, slashIdx).trim() : inner.trim();
      const alphaPart = slashIdx >= 0 ? inner.slice(slashIdx + 1).trim() : null;
      const channels = rgbPart.split(/\s+/);
      if (channels.length === 3) {
        const r = parseRgbChannel(channels[0]!);
        const g = parseRgbChannel(channels[1]!);
        const b = parseRgbChannel(channels[2]!);
        const a = alphaPart !== null ? parseAlphaChannel(alphaPart) : 1;
        if (r !== null && g !== null && b !== null && a !== null) {
          return [r, g, b, a];
        }
      }
    }
  }

  return fallback;
}

export function formatCssColor(color: ColorTuple, alphaScale = 1): string {
  const r = Math.round(clamp01(color[0]) * 255);
  const g = Math.round(clamp01(color[1]) * 255);
  const b = Math.round(clamp01(color[2]) * 255);
  const a = Math.round(clamp01(color[3] * alphaScale) * 10000) / 10000;
  return `rgba(${r}, ${g}, ${b}, ${a})`;
}

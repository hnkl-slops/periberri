/**
 * Text measurement and wrapping, and the flat `GuiDrawCommand` emitter that walks a laid-out
 * `LayoutNode` tree. The boxes themselves come from `yogaLayout.ts`.
 */

import {
  normalizeEdges,
  parseColor,
  type ColorTuple,
  type FontStyle,
  type FontWeight,
  type GuiDrawCommand,
  type GuiGradientStyle,
  type GuiResolvedGradient,
  type GuiResolvedShadow,
  type GuiResolvedTextStroke,
  type GuiShadowStyle,
  type GuiTextStrokeStyle,
  type LayoutNode,
} from './types.ts';
import { loadedFontsVersion } from './fontLoading.ts';
import { nativeTextRasterizer } from './native.ts';

function estimateCharWidth(codePoint: number, fontSize: number): number {
  // CJK / full-width glyphs roughly 1.0em, Latin/digits roughly 0.6em
  if (
    (codePoint >= 0x3000 && codePoint <= 0x9fff) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xff01 && codePoint <= 0xff60)
  ) {
    return fontSize;
  }
  return fontSize * 0.6;
}

export function estimateTextWidth(text: string, fontSize: number, letterSpacing = 0): number {
  let width = 0;
  let charCount = 0;
  for (const ch of text) {
    width += estimateCharWidth(ch.codePointAt(0) ?? 32, fontSize);
    charCount += 1;
  }
  if (charCount > 1 && letterSpacing !== 0) {
    width += (charCount - 1) * letterSpacing;
  }
  return Math.max(0, width);
}

/**
 * What a line may break between: white space, a word, or one CJK character. Closing punctuation stays with what comes
 * before it and opening brackets with what comes after, so neither ends up alone at the wrong end of a line.
 */
const WORD_TOKEN_REGEX =
  /(\s+|[「『（［｛〈《【〔]*(?:[\u3000-\u9fff\uf900-\ufaff\uff01-\uff60]|[^\s\u3000-\u9fff\uf900-\ufaff\uff01-\uff60]+)[、。，．・：；！？」』）］｝〉》】〕ー…]*)/gu;

/**
 * Splits `text` into visual lines matching `@periberri/gui` layout semantics:
 * - Always splits on explicit `\n` newlines.
 * - When `nowrap` is `true` (or `maxWidth` is `null` / `<= 0`), does not wrap paragraphs.
 * - Otherwise wraps cleanly at word/CJK boundaries, falling back to character-level breaks
 *   only when a single unbroken token exceeds `maxWidth`.
 */
export function wrapTextLines(
  text: string,
  maxWidth: number | null,
  measureWidth: (segment: string) => number,
  nowrap = false,
): string[] {
  if (text.length === 0) return [''];
  const paragraphs = text.split('\n');
  const lines: string[] = [];

  for (let p = 0; p < paragraphs.length; p++) {
    const para = paragraphs[p]!;
    if (para.length === 0) {
      lines.push('');
      continue;
    }
    if (nowrap || maxWidth === null || maxWidth <= 0) {
      lines.push(para);
      continue;
    }

    const tokens = para.match(WORD_TOKEN_REGEX) ?? [para];
    let current = '';
    let isFirstTokenInPara = true;

    const pushOversizedToken = (token: string): void => {
      for (const ch of token) {
        if (current.length === 0) {
          current = ch;
        } else if (measureWidth(current + ch) <= maxWidth) {
          current += ch;
        } else {
          lines.push(current);
          current = ch;
        }
      }
    };

    for (let t = 0; t < tokens.length; t++) {
      const tok = tokens[t]!;
      const isWhitespace = /^\s+$/.test(tok);

      if (current.length === 0) {
        if (isWhitespace && !isFirstTokenInPara) {
          continue;
        }
        isFirstTokenInPara = false;
        if (measureWidth(tok) <= maxWidth) {
          current = tok;
        } else {
          pushOversizedToken(tok);
        }
      } else {
        isFirstTokenInPara = false;
        const candidate = current + tok;
        if (measureWidth(candidate) <= maxWidth) {
          current = candidate;
        } else {
          lines.push(current.trimEnd());
          current = '';
          if (!isWhitespace) {
            if (measureWidth(tok) <= maxWidth) {
              current = tok;
            } else {
              pushOversizedToken(tok);
            }
          }
        }
      }
    }

    if (current.length > 0 || tokens.length === 0) {
      lines.push(current);
    }
  }

  return lines.length > 0 ? lines : [''];
}

export interface MeasureTextOptions {
  readonly nowrap?: boolean;
  readonly letterSpacing?: number;
  readonly fontFamily?: string;
  readonly fontWeight?: FontWeight;
  readonly fontStyle?: FontStyle;
}

let sharedMeasureCtx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null | undefined;
const textWidthCache = new Map<string, number>();
let textWidthCacheFontsVersion = 0;

function getSharedMeasureCtx():
  | CanvasRenderingContext2D
  | OffscreenCanvasRenderingContext2D
  | null {
  if (sharedMeasureCtx !== undefined) return sharedMeasureCtx;
  try {
    if (typeof document !== 'undefined') {
      const c = document.createElement('canvas');
      sharedMeasureCtx = c.getContext('2d');
      return sharedMeasureCtx;
    }
    if (typeof OffscreenCanvas !== 'undefined') {
      const c = new OffscreenCanvas(1, 1);
      sharedMeasureCtx = c.getContext('2d');
      return sharedMeasureCtx;
    }
  } catch {
    // Headless environment without Canvas2D
  }
  sharedMeasureCtx = null;
  return null;
}

export function measureTextWidth(segment: string, fontSize: number, options?: MeasureTextOptions): number {
  if (segment.length === 0) return 0;
  const letterSpacing = options?.letterSpacing ?? 0;
  const native = nativeTextRasterizer();
  const ctx = native ? null : getSharedMeasureCtx();
  if (!native && !ctx) {
    return estimateTextWidth(segment, fontSize, letterSpacing);
  }
  const style = options?.fontStyle ?? 'normal';
  const weight = options?.fontWeight ?? 'normal';
  const family = options?.fontFamily ?? 'sans-serif';
  const fontSpec = `${style === 'italic' ? 'italic ' : ''}${weight} ${fontSize}px ${family}`;
  const cacheKey = `${fontSpec}\0${letterSpacing}\0${segment}`;
  const fontsVersion = loadedFontsVersion();
  if (fontsVersion !== textWidthCacheFontsVersion) {
    textWidthCache.clear();
    textWidthCacheFontsVersion = fontsVersion;
  }
  const cached = textWidthCache.get(cacheKey);
  if (cached !== undefined) return cached;

  let width: number;
  if (native) {
    width = native.measure(segment, { family, size: fontSize, weight, style, letterSpacing: 0, tabularNums: false });
  } else {
    ctx!.font = fontSpec;
    width = ctx!.measureText(segment).width;
  }
  if (letterSpacing !== 0) {
    const count = [...segment].length;
    if (count > 1) width += (count - 1) * letterSpacing;
  }
  width = Math.max(0, width);
  if (textWidthCache.size > 4096) textWidthCache.clear();
  textWidthCache.set(cacheKey, width);
  return width;
}

/** Rounded up, so that stroked glyphs never clip against the border of a box, except for a mere estimate. */
function measureSegmentWidth(segment: string, fontSize: number, options?: MeasureTextOptions): number {
  const width = measureTextWidth(segment, fontSize, options);
  return nativeTextRasterizer() || getSharedMeasureCtx() ? Math.ceil(width) : width;
}

/** The lines of a text in a box of this width, broken as `measureTextIntrinsic` counts them. */
export function wrapTextWithin(text: string, maxWidth: number | null, fontSize: number, options?: MeasureTextOptions): string[] {
  const nowrap = options?.nowrap ?? false;
  return wrapTextLines(text, nowrap ? null : maxWidth, (segment) => measureSegmentWidth(segment, fontSize, options), nowrap);
}

export function measureTextIntrinsic(
  text: string,
  fontSize: number,
  lineHeight: number,
  maxWidth: number | null,
  options?: MeasureTextOptions,
): { width: number; height: number } {
  if (text.length === 0) {
    return { width: 0, height: lineHeight };
  }
  const nowrap = options?.nowrap ?? false;
  const lines = wrapTextWithin(text, maxWidth, fontSize, options);

  let widest = 0;
  for (let i = 0; i < lines.length; i++) {
    const lw = measureSegmentWidth(lines[i]!, fontSize, options);
    if (lw > widest) widest = lw;
  }

  return {
    width: !nowrap && maxWidth !== null ? Math.min(widest, maxWidth) : widest,
    height: Math.max(1, lines.length) * lineHeight,
  };
}

function resolveShadow(shadow: GuiShadowStyle): GuiResolvedShadow {
  return {
    color: parseColor(shadow.color, [0, 0, 0, 0.5]),
    blur: shadow.blur,
    offsetX: shadow.offsetX ?? 0,
    offsetY: shadow.offsetY ?? 0,
  };
}

function resolveTextStroke(stroke: GuiTextStrokeStyle): GuiResolvedTextStroke {
  return {
    color: parseColor(stroke.color, [0, 0, 0, 1]),
    width: stroke.width,
  };
}

function resolveGradient(grad: GuiGradientStyle): GuiResolvedGradient {
  return {
    kind: grad.kind,
    ...(grad.shape !== undefined ? { shape: grad.shape } : {}),
    angleDeg: grad.angleDeg ?? 180,
    stops: grad.stops.map((s) => ({
      offset: s.offset,
      color: parseColor(s.color),
    })),
  };
}

const SCROLLBAR_WIDTH = 4;
const SCROLLBAR_INSET = 4;
const SCROLLBAR_MIN_LENGTH = 24;

interface ContextFrame {
  readonly push: GuiDrawCommand;
  readonly pop: GuiDrawCommand;
}

interface ScopedDrawItem {
  readonly zIndex: number;
  readonly order: number;
  readonly context: readonly ContextFrame[];
  readonly command: GuiDrawCommand;
}

class CommandCollector {
  private readonly items: ScopedDrawItem[] = [];
  private readonly contextStack: ContextFrame[] = [];
  private nextOrder = 0;

  /** The opacity that whoever draws the commands applies to all of them. */
  private readonly baseOpacity: number;

  constructor(baseOpacity = 1) {
    this.baseOpacity = baseOpacity;
  }

  private emit(zIndex: number, command: GuiDrawCommand): void {
    this.items.push({
      zIndex,
      order: this.nextOrder++,
      context: this.contextStack.length > 0 ? [...this.contextStack] : [],
      command,
    });
  }

  collectNode(node: LayoutNode): void {
    if (node.effectiveOpacity <= 0) return;

    const { x, y, width, height } = node.rect;
    const style = node.style;
    const z = node.effectiveZIndex;

    const tx = style.translateX ?? 0;
    const ty = style.translateY ?? 0;
    const sx = style.scaleX ?? style.scale ?? 1;
    const sy = style.scaleY ?? style.scale ?? 1;
    const rot = style.rotation ?? 0;
    const hasTransform = tx !== 0 || ty !== 0 || sx !== 1 || sy !== 1 || rot !== 0;

    if (hasTransform) {
      const origin = style.transformOrigin ?? [0.5, 0.5];
      const pushCmd: GuiDrawCommand = {
        kind: 'transformPush',
        x,
        y,
        width,
        height,
        translateX: tx,
        translateY: ty,
        scaleX: sx,
        scaleY: sy,
        rotation: rot,
        transformOrigin: [origin[0], origin[1]],
        zIndex: z,
        nodeId: node.id,
      };
      const popCmd: GuiDrawCommand = {
        kind: 'transformPop',
        zIndex: z,
        nodeId: node.id,
      };
      this.contextStack.push({ push: pushCmd, pop: popCmd });
    }

    if (style.filter !== undefined) {
      const content = new CommandCollector(node.effectiveOpacity);
      content.collectContent(node);
      this.emit(z, {
        kind: 'filter',
        x,
        y,
        width,
        height,
        filter: style.filter,
        content: content.flush(),
        opacity: node.effectiveOpacity / this.baseOpacity,
        zIndex: z,
        nodeId: node.id,
      });
    } else {
      this.collectContent(node);
    }

    if (hasTransform) {
      this.contextStack.pop();
    }
  }

  /** The node's own drawing and its children, inside its transform. */
  private collectContent(node: LayoutNode): void {
    const { x, y, width, height } = node.rect;
    const style = node.style;
    const z = node.effectiveZIndex;
    const opacity = node.effectiveOpacity / this.baseOpacity;

    const border = {
      ...(style.borderColor !== undefined ? { borderColor: parseColor(style.borderColor) } : {}),
      ...(style.borderWidth !== undefined ? { borderWidth: style.borderWidth } : {}),
    };

    // Background / container frame emission
    if (node.hostType === 'nineSlice' && node.props.texture) {
      this.emit(z, {
        kind: 'nineSlice',
        x,
        y,
        width,
        height,
        texture: node.props.texture,
        slices: node.props.slices ?? [8, 8, 8, 8],
        tint: parseColor(node.props.tint, [1, 1, 1, 1]),
        opacity,
        zIndex: z,
        nodeId: node.id,
      });
    } else if (node.hostType === 'sprite' && node.props.texture) {
      this.emit(z, {
        kind: 'sprite',
        x,
        y,
        width,
        height,
        texture: node.props.texture,
        tint: parseColor(node.props.tint, [1, 1, 1, 1]),
        opacity,
        zIndex: z,
        nodeId: node.id,
      });
    } else if (
      style.backgroundColor !== undefined ||
      style.backgroundGradient !== undefined ||
      style.backdropFilter !== undefined ||
      style.boxShadow !== undefined ||
      (style.borderWidth ?? 0) > 0
    ) {
      const bgColor: ColorTuple =
        style.backgroundColor !== undefined ? parseColor(style.backgroundColor) : [0, 0, 0, 0];
      this.emit(z, {
        kind: 'rect',
        x,
        y,
        width,
        height,
        color: bgColor,
        borderRadius: style.borderRadius ?? 0,
        // A shader paints over the background, so the border waits until after it.
        ...(style.shader === undefined ? border : {}),
        ...(style.backgroundGradient !== undefined
          ? { backgroundGradient: resolveGradient(style.backgroundGradient) }
          : {}),
        ...(style.backdropFilter !== undefined ? { backdropFilter: style.backdropFilter } : {}),
        ...(style.boxShadow !== undefined ? { boxShadow: resolveShadow(style.boxShadow) } : {}),
        opacity,
        zIndex: z,
        nodeId: node.id,
      });
    }

    if (style.shader !== undefined) {
      this.emit(z, {
        kind: 'shader',
        x,
        y,
        width,
        height,
        borderRadius: style.borderRadius ?? 0,
        shader: style.shader,
        opacity,
        zIndex: z,
        nodeId: node.id,
      });
      if ((style.borderWidth ?? 0) > 0) {
        this.emit(z, {
          kind: 'rect',
          x,
          y,
          width,
          height,
          color: [0, 0, 0, 0],
          borderRadius: style.borderRadius ?? 0,
          ...border,
          opacity,
          zIndex: z,
          nodeId: node.id,
        });
      }
    }

    // Foreground host-specific payload emission
    if (node.hostType === 'vector') {
      this.emit(z, {
        kind: 'vector',
        x,
        y,
        width,
        height,
        shapes: node.props.shapes ?? [],
        opacity,
        zIndex: z,
        nodeId: node.id,
      });
    } else if (node.hostType === 'surface') {
      this.emit(z, {
        kind: 'surface',
        x,
        y,
        width,
        height,
        borderRadius: node.props.borderRadius ?? style.borderRadius ?? 0,
        ...(node.props.onPaint !== undefined ? { onPaint: node.props.onPaint } : {}),
        ...(node.props.paintKey !== undefined ? { paintKey: node.props.paintKey } : {}),
        ...(node.props.imageSource !== undefined ? { imageSource: node.props.imageSource } : {}),
        opacity,
        zIndex: z,
        nodeId: node.id,
      });
    } else if (node.hostType === 'text') {
      const pad = normalizeEdges(style.padding);
      const fontSize = style.fontSize ?? 16;
      const lineHeight = style.lineHeight ?? Math.round(fontSize * 1.4);
      const box = {
        width: Math.max(0, width - pad.left - pad.right),
        height: Math.max(0, height - pad.top - pad.bottom),
      };
      const { pieces } = node.props;
      pieces?.place({
        ...box,
        fontSize,
        lineHeight,
        align: style.textAlign ?? 'left',
        nowrap: style.nowrap,
        letterSpacing: style.letterSpacing,
        fontFamily: style.fontFamily,
        fontWeight: style.fontWeight,
        fontStyle: style.fontStyle,
      });
      this.emit(z, {
        kind: 'text',
        x: x + pad.left,
        y: y + pad.top,
        ...box,
        text: pieces ? pieces.visibleText : (node.props.text ?? ''),
        ...(pieces ? { pieces: pieces.pieces } : {}),
        fontSize,
        lineHeight,
        color: parseColor(style.color, [1, 1, 1, 1]),
        align: style.textAlign ?? 'left',
        ...(style.fontFamily !== undefined ? { fontFamily: style.fontFamily } : {}),
        ...(style.fontWeight !== undefined ? { fontWeight: style.fontWeight } : {}),
        ...(style.fontStyle !== undefined ? { fontStyle: style.fontStyle } : {}),
        ...(style.letterSpacing !== undefined ? { letterSpacing: style.letterSpacing } : {}),
        ...(style.tabularNums !== undefined ? { tabularNums: style.tabularNums } : {}),
        ...(style.nowrap !== undefined ? { nowrap: style.nowrap } : {}),
        ...(style.textShadow !== undefined ? { textShadow: resolveShadow(style.textShadow) } : {}),
        ...(style.textStroke !== undefined
          ? { textStroke: resolveTextStroke(style.textStroke) }
          : {}),
        opacity,
        zIndex: z,
        nodeId: node.id,
      });
    }

    const needsClip =
      node.hostType === 'clip' || style.overflow === 'hidden' || style.overflow === 'scroll';
    if (needsClip) {
      const clipPush: GuiDrawCommand = {
        kind: 'clipPush',
        x,
        y,
        width,
        height,
        ...(style.borderRadius !== undefined && style.borderRadius > 0
          ? { borderRadius: style.borderRadius }
          : {}),
        zIndex: z,
      };
      const clipPop: GuiDrawCommand = { kind: 'clipPop', zIndex: z };
      this.contextStack.push({ push: clipPush, pop: clipPop });
    }

    for (let i = 0; i < node.children.length; i++) {
      this.collectNode(node.children[i]!);
    }

    if (style.scrollbarColor !== undefined && node.maxScrollY > 0) {
      // The track keeps clear of the rounded corners.
      const inset = Math.max(SCROLLBAR_INSET, style.borderRadius ?? 0);
      const track = Math.max(0, height - inset * 2);
      const length = Math.min(track, Math.max(SCROLLBAR_MIN_LENGTH, (track * height) / (height + node.maxScrollY)));
      this.emit(z, {
        kind: 'rect',
        x: x + width - SCROLLBAR_INSET - SCROLLBAR_WIDTH,
        y: y + inset + (track - length) * (node.scrollY / node.maxScrollY),
        width: SCROLLBAR_WIDTH,
        height: length,
        color: parseColor(style.scrollbarColor),
        borderRadius: SCROLLBAR_WIDTH / 2,
        opacity,
        zIndex: z,
        nodeId: node.id,
      });
    }

    if (needsClip) {
      this.contextStack.pop();
    }
  }

  flush(): GuiDrawCommand[] {
    if (this.items.length === 0) return [];

    let needsSort = false;
    for (let i = 1; i < this.items.length; i++) {
      if (this.items[i]!.zIndex < this.items[i - 1]!.zIndex) {
        needsSort = true;
        break;
      }
    }

    const ordered = needsSort
      ? [...this.items].sort((a, b) =>
          a.zIndex !== b.zIndex ? a.zIndex - b.zIndex : a.order - b.order,
        )
      : this.items;

    const out: GuiDrawCommand[] = [];
    const active: ContextFrame[] = [];

    for (let i = 0; i < ordered.length; i++) {
      const item = ordered[i]!;
      const target = item.context;

      let common = 0;
      const maxCommon = Math.min(active.length, target.length);
      while (common < maxCommon && active[common] === target[common]) {
        common += 1;
      }

      while (active.length > common) {
        out.push(active.pop()!.pop);
      }

      while (active.length < target.length) {
        const frame = target[active.length]!;
        out.push(frame.push);
        active.push(frame);
      }

      out.push(item.command);
    }

    while (active.length > 0) {
      out.push(active.pop()!.pop);
    }

    return out;
  }
}

/**
 * Traverses a laid-out `LayoutNode` tree and emits a flat list of GPU/Canvas-ready `GuiDrawCommand`s.
 */
export function emitDrawCommands(root: LayoutNode): GuiDrawCommand[] {
  const collector = new CommandCollector();
  collector.collectNode(root);
  return collector.flush();
}

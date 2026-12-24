/**
 * 2-Pass Lookahead Japanese Typography (`layoutText` / `sliceVisibleGlyphs`) & `MsdfTextPass`.
 *
 * Pass 1 computes ALL line breaks (Japanese head/tail kinsoku, English word-wrap,
 * `[ruby=...]` width expansion, `[tcy]` horizontal-in-vertical clusters, and inline icons)
 * and final `(x, y)` coordinates BEFORE typewriter reveal begins.
 * Pass 2 simply slices glyphs by `sourceCharIndex < visibleCount`, guaranteeing a glyph
 * NEVER jumps to the next line mid-typewriter.
 */

import { mat4, mat4Ortho, type Mat4 } from '@periberri/core';
import {
  GpuBufferUsage,
  type GpuBindGroupHandle,
  type GpuBufferHandle,
  type GpuDevice,
  type GpuPipelineHandle,
  type GpuSamplerHandle,
  type GpuShaderHandle,
  type GpuTextureHandle,
} from '@periberri/hal';
import type { RenderPass, RenderPassContext } from './graph.ts';
import { GrowingBuffer } from './growingBuffer.ts';
import { InstanceScratch } from './instanceScratch.ts';
import { blendStateForMode } from './passes2d.ts';
import { MSDF_TEXT_WGSL } from './shaders.ts';

// ---------------------------------------------------------------------------
// Markup input types (structurally compatible with `@periberri/dialogue` ParsedMarkup)
// ---------------------------------------------------------------------------

export interface MarkupSpanRange {
  readonly start: number;
  readonly end: number;
}

export interface MarkupRubySpan extends MarkupSpanRange {
  readonly base: string;
  readonly reading: string;
}

export interface MarkupColorSpan extends MarkupSpanRange {
  readonly color: string;
}

export interface InlineIconSpan {
  /** Code-point index in `plainText` where the icon replaces or sits at a placeholder char. */
  readonly charIndex: number;
  readonly iconId: string;
  readonly widthRatio?: number;
}

export interface ParsedMarkupLike {
  readonly plainText: string;
  readonly rubies?: readonly MarkupRubySpan[];
  readonly emphases?: readonly MarkupSpanRange[];
  readonly tcys?: readonly MarkupSpanRange[];
  readonly colors?: readonly MarkupColorSpan[];
  readonly icons?: readonly InlineIconSpan[];
}

export type WritingMode = 'horizontal-tb' | 'vertical-rl';

// ---------------------------------------------------------------------------
// Japanese Kinsoku & Tategaki character tables
// ---------------------------------------------------------------------------

/** Head-forbidden characters (行頭禁則): must not begin a wrapped line. */
export const KINSOKU_HEAD_FORBIDDEN = new Set<string>(
  Array.from(
    '、。！？）」』】〉》〕］｝っゃゅょゎぁぃぅぇぉッャュョヮァィゥェォー〜・：；.,!?)]:;',
  ),
);

/** Tail-forbidden characters (行末禁則): must not end a wrapped line. */
export const KINSOKU_TAIL_FORBIDDEN = new Set<string>(Array.from('（「『【〈《〔［｛([{'));

/** Characters rotated 90° clockwise in `'vertical-rl'` (tategaki) layout. */
export const VERTICAL_ROTATED_CHARS = new Set<string>(
  Array.from('ー〜（）「」『』【】〈〉《》〔〕［］｛｝…―—()[]{}<>-–'),
);

/** Sesame emphasis dot (傍点 / ゴマ点) used for `[em]` in Japanese typography. */
export const SESAME_DOT = '\uFE45'; // ﹅

// ---------------------------------------------------------------------------
// Font Atlas Metrics
// ---------------------------------------------------------------------------

export interface GlyphMetric {
  readonly u0: number;
  readonly v0: number;
  readonly u1: number;
  readonly v1: number;
  /** Advance normalized to 1em (e.g. `1.0` for CJK full-width, `0.55` for ASCII). */
  readonly advance: number;
  readonly width: number;
  readonly height: number;
  readonly bearingX: number;
  readonly bearingY: number;
}

export interface MsdfFontAtlas {
  readonly texture: GpuTextureHandle;
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly pxRange: number;
  readonly glyphs: ReadonlyMap<string, GlyphMetric>;
  readonly icons?: ReadonlyMap<string, GlyphMetric>;
  readonly defaultGlyph: GlyphMetric;
}

export function isHalfWidthChar(ch: string): boolean {
  const code = ch.codePointAt(0) ?? 0;
  return code < 0x2e80 && code !== 0x3000;
}

export function getGlyphAdvance(ch: string, fontSize: number, atlas?: MsdfFontAtlas): number {
  const m = atlas?.glyphs.get(ch);
  if (m) return m.advance * fontSize;
  if (ch === ' ') return fontSize * 0.35;
  if (ch === '\t') return fontSize * 1.4;
  return isHalfWidthChar(ch) ? fontSize * 0.55 : fontSize;
}

export function createDefaultFontAtlas(texture: GpuTextureHandle, fontSize = 32): MsdfFontAtlas {
  const defaultGlyph: GlyphMetric = {
    u0: 0,
    v0: 0,
    u1: 1,
    v1: 1,
    advance: 1,
    width: 1,
    height: 1,
    bearingX: 0,
    bearingY: 0,
  };
  return {
    texture,
    fontSize,
    lineHeight: 1.5,
    pxRange: 4,
    glyphs: new Map<string, GlyphMetric>(),
    icons: new Map<string, GlyphMetric>(),
    defaultGlyph,
  };
}

// ---------------------------------------------------------------------------
// Lightweight built-in inline markup parser (for raw string convenience)
// ---------------------------------------------------------------------------

function unquoteParam(raw: string): string {
  const t = raw.trim();
  if (
    (t.startsWith('"') && t.endsWith('"') && t.length >= 2) ||
    (t.startsWith("'") && t.endsWith("'") && t.length >= 2)
  ) {
    return t.slice(1, -1);
  }
  return t;
}

/**
 * Parses PeriBerri inline markup (`[ruby=...]`, `[em]`, `[tcy]`, `[color=...]`, `[icon=...]`,
 * `[wait]`, `[!cue]`, `[~name]`) into a `ParsedMarkupLike` structure for `layoutText`.
 * Callers using `@periberri/dialogue`'s `parseInlineMarkup` can pass its output directly too.
 */
export function parseTextMarkup(raw: string): ParsedMarkupLike {
  const chars: string[] = [];
  const rubies: MarkupRubySpan[] = [];
  const emphases: MarkupSpanRange[] = [];
  const tcys: MarkupSpanRange[] = [];
  const colors: MarkupColorSpan[] = [];
  const icons: InlineIconSpan[] = [];
  const stack: { tag: string; start: number; param?: string }[] = [];

  let i = 0;
  while (i < raw.length) {
    const ch = raw[i]!;
    if (ch === '\\' && i + 1 < raw.length && (raw[i + 1] === '[' || raw[i + 1] === ']')) {
      chars.push(raw[i + 1]!);
      i += 2;
      continue;
    }
    if (ch === '[') {
      const close = raw.indexOf(']', i + 1);
      if (close !== -1) {
        const inner = raw.slice(i + 1, close).trim();
        if (inner === 'wait' || inner === 'wait/' || inner.startsWith('!') || inner.startsWith('~')) {
          i = close + 1;
          continue;
        }
        if (inner.startsWith('icon=')) {
          const iconId = unquoteParam(inner.slice(5));
          const idx = chars.length;
          chars.push('\uFFFC'); // Object replacement char placeholder
          icons.push({ charIndex: idx, iconId });
          i = close + 1;
          continue;
        }
        if (inner.startsWith('/')) {
          const name = inner.slice(1).trim();
          for (let s = stack.length - 1; s >= 0; s--) {
            if (stack[s]!.tag === name) {
              const entry = stack.splice(s, 1)[0]!;
              const end = chars.length;
              if (name === 'ruby') {
                rubies.push({
                  start: entry.start,
                  end,
                  base: chars.slice(entry.start, end).join(''),
                  reading: entry.param ?? '',
                });
              } else if (name === 'em') {
                emphases.push({ start: entry.start, end });
              } else if (name === 'tcy') {
                tcys.push({ start: entry.start, end });
              } else if (name === 'color') {
                colors.push({ start: entry.start, end, color: entry.param ?? '#ffffff' });
              }
              break;
            }
          }
          i = close + 1;
          continue;
        }
        if (inner === 'em' || inner === 'tcy') {
          stack.push({ tag: inner, start: chars.length });
          i = close + 1;
          continue;
        }
        if (inner.startsWith('ruby=')) {
          stack.push({ tag: 'ruby', start: chars.length, param: unquoteParam(inner.slice(5)) });
          i = close + 1;
          continue;
        }
        if (inner.startsWith('color=')) {
          stack.push({ tag: 'color', start: chars.length, param: unquoteParam(inner.slice(6)) });
          i = close + 1;
          continue;
        }
        if (inner.startsWith('speed=')) {
          stack.push({ tag: 'speed', start: chars.length, param: unquoteParam(inner.slice(6)) });
          i = close + 1;
          continue;
        }
      }
    }

    const code = raw.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < raw.length) {
      const next = raw.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        chars.push(raw.slice(i, i + 2));
        i += 2;
        continue;
      }
    }
    chars.push(ch);
    i += 1;
  }

  return {
    plainText: chars.join(''),
    rubies,
    emphases,
    tcys,
    colors,
    icons,
  };
}

// ---------------------------------------------------------------------------
// 2-Pass Lookahead Layout Engine
// ---------------------------------------------------------------------------

export interface TextLayoutOptions {
  readonly fontSize: number;
  /** Maximum inline extent in pixels (`maxWidth` for horizontal, `maxHeight` for vertical-rl). */
  readonly maxExtent: number;
  readonly lineHeight?: number;
  readonly writingMode?: WritingMode;
  /** BCP-47 locale tag (`'ja'` uses sesame emphasis dots `﹅`; Western locales apply italic shear). */
  readonly locale?: string;
  readonly rubyScale?: number;
  readonly italicShear?: number;
  readonly atlas?: MsdfFontAtlas;
  readonly defaultColor?: readonly [number, number, number, number];
  /** Starting X for `'vertical-rl'` rightmost column (defaults to `maxExtent` or box width). */
  readonly verticalOriginX?: number;
}

export type PositionedGlyphKind = 'base' | 'ruby' | 'emphasis-dot' | 'tcy' | 'icon';

export interface PositionedGlyph {
  readonly char: string;
  readonly kind: PositionedGlyphKind;
  readonly sourceCharIndex: number;
  readonly lineIndex: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fontSize: number;
  readonly rotation: number;
  readonly italicShear: number;
  readonly color: readonly [number, number, number, number];
  readonly iconId?: string;
}

export interface TextLayoutResult {
  readonly plainText: string;
  readonly totalChars: number;
  readonly writingMode: WritingMode;
  readonly locale: string;
  readonly lineCount: number;
  readonly boundsWidth: number;
  readonly boundsHeight: number;
  readonly glyphs: readonly PositionedGlyph[];
}

interface LayoutCluster {
  readonly startChar: number;
  readonly endChar: number; // exclusive
  readonly chars: readonly string[];
  readonly kind: 'char' | 'ruby' | 'tcy' | 'icon' | 'newline';
  readonly rubyReading?: string;
  readonly iconId?: string;
  /** Inline extent along the reading direction (already includes ruby expansion). */
  readonly advance: number;
  readonly baseAdvance: number;
  readonly isAsciiWordChar: boolean;
  readonly isSpace: boolean;
  readonly headForbidden: boolean;
  readonly tailForbidden: boolean;
}

function parseColorRgba(
  css: string | undefined,
  fallback: readonly [number, number, number, number],
): readonly [number, number, number, number] {
  if (!css) return fallback;
  const trimmed = css.trim();
  if (trimmed.startsWith('#')) {
    const hex = trimmed.slice(1);
    if (hex.length === 6) {
      const r = parseInt(hex.slice(0, 2), 16) / 255;
      const g = parseInt(hex.slice(2, 4), 16) / 255;
      const b = parseInt(hex.slice(4, 6), 16) / 255;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
        return [r, g, b, fallback[3]];
      }
    } else if (hex.length === 8) {
      const r = parseInt(hex.slice(0, 2), 16) / 255;
      const g = parseInt(hex.slice(2, 4), 16) / 255;
      const b = parseInt(hex.slice(4, 6), 16) / 255;
      const a = parseInt(hex.slice(6, 8), 16) / 255;
      if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) && Number.isFinite(a)) {
        return [r, g, b, a];
      }
    }
  }
  return fallback;
}

function isAsciiWordCharacter(ch: string): boolean {
  const code = ch.charCodeAt(0);
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    ch === "'" ||
    ch === '-' ||
    ch === '_'
  );
}

/**
 * Pass 1: Pre-computes ALL line breaks (kinsoku, word-wrap, ruby width expansion, tcy)
 * and immutable `(x, y)` coordinates for every glyph in the full text.
 */
export function layoutText(
  input: string | ParsedMarkupLike,
  options: TextLayoutOptions,
): TextLayoutResult {
  const parsed: ParsedMarkupLike = typeof input === 'string' ? parseTextMarkup(input) : input;
  const chars = Array.from(parsed.plainText);
  const totalChars = chars.length;

  const fontSize = options.fontSize;
  const lineStep = fontSize * (options.lineHeight ?? 1.6);
  const writingMode: WritingMode = options.writingMode ?? 'horizontal-tb';
  const locale = options.locale ?? 'ja';
  const isJapaneseLocale = locale.toLowerCase().startsWith('ja');
  const rubyScale = options.rubyScale ?? 0.5;
  const rubyFontSize = fontSize * rubyScale;
  const italicShear = options.italicShear ?? 0.22;
  const defaultColor: readonly [number, number, number, number] = options.defaultColor ?? [1, 1, 1, 1];
  const maxExtent = Math.max(fontSize, options.maxExtent);

  // Build fast per-char style lookup tables
  const emMask = new Uint8Array(totalChars);
  if (parsed.emphases) {
    for (let i = 0; i < parsed.emphases.length; i++) {
      const s = parsed.emphases[i]!;
      for (let c = Math.max(0, s.start); c < Math.min(totalChars, s.end); c++) {
        emMask[c] = 1;
      }
    }
  }

  const colorMap: (readonly [number, number, number, number])[] = new Array(totalChars).fill(
    defaultColor,
  );
  if (parsed.colors) {
    for (let i = 0; i < parsed.colors.length; i++) {
      const span = parsed.colors[i]!;
      const rgba = parseColorRgba(span.color, defaultColor);
      for (let c = Math.max(0, span.start); c < Math.min(totalChars, span.end); c++) {
        colorMap[c] = rgba;
      }
    }
  }

  const rubyByStart = new Map<number, MarkupRubySpan>();
  if (parsed.rubies) {
    for (let i = 0; i < parsed.rubies.length; i++) {
      const r = parsed.rubies[i]!;
      if (r.end > r.start) rubyByStart.set(r.start, r);
    }
  }

  const tcyByStart = new Map<number, MarkupSpanRange>();
  if (parsed.tcys) {
    for (let i = 0; i < parsed.tcys.length; i++) {
      const tc = parsed.tcys[i]!;
      if (tc.end > tc.start) tcyByStart.set(tc.start, tc);
    }
  }

  const iconByIndex = new Map<number, InlineIconSpan>();
  if (parsed.icons) {
    for (let i = 0; i < parsed.icons.length; i++) {
      const ic = parsed.icons[i]!;
      iconByIndex.set(ic.charIndex, ic);
    }
  }

  const charInlineAdvance = (ch: string, sz: number): number => {
    if (writingMode === 'vertical-rl') {
      return ch === ' ' ? sz * 0.5 : sz;
    }
    return getGlyphAdvance(ch, sz, options.atlas);
  };

  // Step 1: Segment characters into atomic layout clusters (ruby, tcy, icon, newline, single char)
  const clusters: LayoutCluster[] = [];
  let idx = 0;
  while (idx < totalChars) {
    const ch = chars[idx]!;
    if (ch === '\n') {
      clusters.push({
        startChar: idx,
        endChar: idx + 1,
        chars: [ch],
        kind: 'newline',
        advance: 0,
        baseAdvance: 0,
        isAsciiWordChar: false,
        isSpace: false,
        headForbidden: false,
        tailForbidden: false,
      });
      idx += 1;
      continue;
    }

    const icon = iconByIndex.get(idx);
    if (icon) {
      const iconAdv = fontSize * (icon.widthRatio ?? 1);
      clusters.push({
        startChar: idx,
        endChar: idx + 1,
        chars: [ch],
        kind: 'icon',
        iconId: icon.iconId,
        advance: iconAdv,
        baseAdvance: iconAdv,
        isAsciiWordChar: false,
        isSpace: false,
        headForbidden: false,
        tailForbidden: false,
      });
      idx += 1;
      continue;
    }

    const tcy = tcyByStart.get(idx);
    if (tcy && writingMode === 'vertical-rl') {
      const slice = chars.slice(tcy.start, Math.min(totalChars, tcy.end));
      clusters.push({
        startChar: tcy.start,
        endChar: tcy.start + slice.length,
        chars: slice,
        kind: 'tcy',
        advance: fontSize, // All tcy chars sit horizontally inside 1 vertical em-box
        baseAdvance: fontSize,
        isAsciiWordChar: false,
        isSpace: false,
        headForbidden: false,
        tailForbidden: false,
      });
      idx = tcy.start + slice.length;
      continue;
    }

    const ruby = rubyByStart.get(idx);
    if (ruby) {
      const slice = chars.slice(ruby.start, Math.min(totalChars, ruby.end));
      let baseAdv = 0;
      for (let k = 0; k < slice.length; k++) {
        baseAdv += charInlineAdvance(slice[k]!, fontSize);
      }
      const readingChars = Array.from(ruby.reading);
      let readingAdv = 0;
      for (let k = 0; k < readingChars.length; k++) {
        readingAdv += charInlineAdvance(readingChars[k]!, rubyFontSize);
      }
      // Ruby width expansion: reserve max(base, reading) in Pass 1 so wrapping accounts for wide ruby
      const expandedAdv = Math.max(baseAdv, readingAdv);
      const firstCh = slice[0]!;
      const lastCh = slice[slice.length - 1]!;
      clusters.push({
        startChar: ruby.start,
        endChar: ruby.start + slice.length,
        chars: slice,
        kind: 'ruby',
        rubyReading: ruby.reading,
        advance: expandedAdv,
        baseAdvance: baseAdv,
        isAsciiWordChar: false,
        isSpace: false,
        headForbidden: KINSOKU_HEAD_FORBIDDEN.has(firstCh),
        tailForbidden: KINSOKU_TAIL_FORBIDDEN.has(lastCh),
      });
      idx = ruby.start + slice.length;
      continue;
    }

    const adv = charInlineAdvance(ch, fontSize);
    clusters.push({
      startChar: idx,
      endChar: idx + 1,
      chars: [ch],
      kind: 'char',
      advance: adv,
      baseAdvance: adv,
      isAsciiWordChar: isAsciiWordCharacter(ch),
      isSpace: ch === ' ',
      headForbidden: KINSOKU_HEAD_FORBIDDEN.has(ch),
      tailForbidden: KINSOKU_TAIL_FORBIDDEN.has(ch),
    });
    idx += 1;
  }

  // Step 2: Line breaking with Japanese head/tail kinsoku & English word-wrap
  const lines: LayoutCluster[][] = [];
  let currentLine: LayoutCluster[] = [];
  let cursor = 0;

  const commitLine = (): void => {
    lines.push(currentLine);
    currentLine = [];
    cursor = 0;
  };

  let ci = 0;
  while (ci < clusters.length) {
    const cluster = clusters[ci]!;

    if (cluster.kind === 'newline') {
      commitLine();
      ci += 1;
      continue;
    }

    // English / ASCII word-wrap grouping (keep contiguous Latin/digit word together when horizontal)
    if (writingMode === 'horizontal-tb' && cluster.isAsciiWordChar) {
      let wordEnd = ci + 1;
      let wordAdv = cluster.advance;
      while (wordEnd < clusters.length && clusters[wordEnd]!.isAsciiWordChar) {
        wordAdv += clusters[wordEnd]!.advance;
        wordEnd += 1;
      }
      // Attach trailing head-forbidden punctuation (e.g. `,` or `.`) to the word
      while (wordEnd < clusters.length && clusters[wordEnd]!.headForbidden) {
        wordAdv += clusters[wordEnd]!.advance;
        wordEnd += 1;
      }

      if (currentLine.length > 0 && cursor + wordAdv > maxExtent + 1e-4) {
        // Tail-forbidden check on current line before breaking
        const carryTail: LayoutCluster[] = [];
        while (currentLine.length > 0 && currentLine[currentLine.length - 1]!.tailForbidden) {
          carryTail.unshift(currentLine.pop()!);
        }
        commitLine();
        for (let k = 0; k < carryTail.length; k++) {
          currentLine.push(carryTail[k]!);
          cursor += carryTail[k]!.advance;
        }
      }

      for (let k = ci; k < wordEnd; k++) {
        const wc = clusters[k]!;
        if (currentLine.length > 0 && cursor + wc.advance > maxExtent + 1e-4) {
          commitLine();
        }
        currentLine.push(wc);
        cursor += wc.advance;
      }
      ci = wordEnd;
      continue;
    }

    // Skip leading ASCII space on wrapped lines
    if (currentLine.length === 0 && cluster.isSpace && lines.length > 0) {
      ci += 1;
      continue;
    }

    if (currentLine.length > 0 && cursor + cluster.advance > maxExtent + 1e-4) {
      // Kinsoku head-forbidden (行頭禁則): pull previous non-forbidden cluster to next line (oidashi)
      // or hang punctuation if line only has 1 cluster.
      if (cluster.headForbidden) {
        if (currentLine.length > 1) {
          // Pull trailing cluster (and any preceding tail-forbidden openers) down to the next line
          const pulled: LayoutCluster[] = [currentLine.pop()!];
          while (currentLine.length > 0 && currentLine[currentLine.length - 1]!.tailForbidden) {
            pulled.unshift(currentLine.pop()!);
          }
          commitLine();
          for (let k = 0; k < pulled.length; k++) {
            currentLine.push(pulled[k]!);
            cursor += pulled[k]!.advance;
          }
          currentLine.push(cluster);
          cursor += cluster.advance;
          ci += 1;
          continue;
        } else {
          // Single long cluster already on line: hang punctuation at end of line (burasage)
          currentLine.push(cluster);
          cursor += cluster.advance;
          ci += 1;
          continue;
        }
      }

      // Kinsoku tail-forbidden (行末禁則): push trailing opening brackets to the new line
      const carryTail: LayoutCluster[] = [];
      while (currentLine.length > 0 && currentLine[currentLine.length - 1]!.tailForbidden) {
        carryTail.unshift(currentLine.pop()!);
      }
      commitLine();
      for (let k = 0; k < carryTail.length; k++) {
        currentLine.push(carryTail[k]!);
        cursor += carryTail[k]!.advance;
      }
    }

    currentLine.push(cluster);
    cursor += cluster.advance;
    ci += 1;
  }

  if (currentLine.length > 0 || lines.length === 0) {
    lines.push(currentLine);
  }

  // Step 3: Emit immutable PositionedGlyph coordinates for Pass 1
  const glyphs: PositionedGlyph[] = [];
  const lineCount = lines.length;
  const verticalOriginX = options.verticalOriginX ?? lineCount * lineStep;

  let maxRight = 0;
  let maxBottom = 0;

  for (let lineIdx = 0; lineIdx < lineCount; lineIdx++) {
    const line = lines[lineIdx]!;
    let inlinePos = 0;

    for (let cIdx = 0; cIdx < line.length; cIdx++) {
      const cluster = line[cIdx]!;

      if (cluster.kind === 'icon') {
        const x =
          writingMode === 'horizontal-tb'
            ? inlinePos
            : verticalOriginX - (lineIdx + 1) * lineStep + (lineStep - fontSize) * 0.5;
        const y =
          writingMode === 'horizontal-tb' ? lineIdx * lineStep : inlinePos;
        glyphs.push({
          char: '\uFFFC',
          kind: 'icon',
          sourceCharIndex: cluster.startChar,
          lineIndex: lineIdx,
          x,
          y,
          width: cluster.advance,
          height: fontSize,
          fontSize,
          rotation: 0,
          italicShear: 0,
          color: colorMap[cluster.startChar] ?? defaultColor,
          iconId: cluster.iconId,
        });
        maxRight = Math.max(maxRight, x + cluster.advance);
        maxBottom = Math.max(maxBottom, y + fontSize);
        inlinePos += cluster.advance;
        continue;
      }

      if (cluster.kind === 'tcy' && writingMode === 'vertical-rl') {
        // Horizontal-in-vertical cluster (縦中横)
        const colX = verticalOriginX - (lineIdx + 1) * lineStep + (lineStep - fontSize) * 0.5;
        const count = cluster.chars.length;
        const subScale = count <= 2 ? 0.55 : Math.max(0.35, 1 / count);
        const subSize = fontSize * subScale;
        const totalW = count * subSize;
        const startX = colX + (fontSize - totalW) * 0.5;
        const y = inlinePos + (fontSize - subSize) * 0.5;

        for (let k = 0; k < count; k++) {
          const ch = cluster.chars[k]!;
          const srcIdx = cluster.startChar + k;
          const gx = startX + k * subSize;
          glyphs.push({
            char: ch,
            kind: 'tcy',
            sourceCharIndex: srcIdx,
            lineIndex: lineIdx,
            x: gx,
            y,
            width: subSize,
            height: subSize,
            fontSize: subSize,
            rotation: 0,
            italicShear: !isJapaneseLocale && emMask[srcIdx] === 1 ? italicShear : 0,
            color: colorMap[srcIdx] ?? defaultColor,
          });
        }
        maxRight = Math.max(maxRight, colX + fontSize);
        maxBottom = Math.max(maxBottom, inlinePos + fontSize);
        inlinePos += cluster.advance;
        continue;
      }

      // Base characters (either standalone `'char'` or `'ruby'` cluster)
      const baseStartOffset = (cluster.advance - cluster.baseAdvance) * 0.5;
      let subOffset = inlinePos + baseStartOffset;

      for (let k = 0; k < cluster.chars.length; k++) {
        const ch = cluster.chars[k]!;
        const srcIdx = cluster.startChar + k;
        const adv = charInlineAdvance(ch, fontSize);
        const isEm = emMask[srcIdx] === 1;
        const glyphShear = !isJapaneseLocale && isEm ? italicShear : 0;
        const rotation =
          writingMode === 'vertical-rl' && VERTICAL_ROTATED_CHARS.has(ch) ? Math.PI * 0.5 : 0;

        let gx: number;
        let gy: number;
        if (writingMode === 'horizontal-tb') {
          gx = subOffset;
          gy = lineIdx * lineStep;
        } else {
          gx = verticalOriginX - (lineIdx + 1) * lineStep + (lineStep - fontSize) * 0.5;
          gy = subOffset;
        }

        glyphs.push({
          char: ch,
          kind: 'base',
          sourceCharIndex: srcIdx,
          lineIndex: lineIdx,
          x: gx,
          y: gy,
          width: writingMode === 'horizontal-tb' ? adv : fontSize,
          height: fontSize,
          fontSize,
          rotation,
          italicShear: glyphShear,
          color: colorMap[srcIdx] ?? defaultColor,
        });

        // Japanese locale `[em]` emits sesame emphasis dot `﹅` above (horizontal) or right of (vertical) glyph
        if (isJapaneseLocale && isEm && cluster.kind !== 'ruby') {
          const dotSize = fontSize * 0.35;
          const dotX =
            writingMode === 'horizontal-tb'
              ? gx + (adv - dotSize) * 0.5
              : gx + fontSize + dotSize * 0.15;
          const dotY =
            writingMode === 'horizontal-tb'
              ? gy - dotSize * 0.9
              : gy + (fontSize - dotSize) * 0.5;
          glyphs.push({
            char: SESAME_DOT,
            kind: 'emphasis-dot',
            sourceCharIndex: srcIdx,
            lineIndex: lineIdx,
            x: dotX,
            y: dotY,
            width: dotSize,
            height: dotSize,
            fontSize: dotSize,
            rotation: 0,
            italicShear: 0,
            color: colorMap[srcIdx] ?? defaultColor,
          });
        }

        maxRight = Math.max(maxRight, gx + (writingMode === 'horizontal-tb' ? adv : fontSize));
        maxBottom = Math.max(maxBottom, gy + fontSize);
        subOffset += adv;
      }

      // Emit ruby reading glyphs centered over (horizontal) or beside (vertical) the cluster
      if (cluster.kind === 'ruby' && cluster.rubyReading) {
        const rChars = Array.from(cluster.rubyReading);
        let rTotal = 0;
        for (let k = 0; k < rChars.length; k++) {
          rTotal += charInlineAdvance(rChars[k]!, rubyFontSize);
        }
        let rPos = inlinePos + (cluster.advance - rTotal) * 0.5;
        for (let k = 0; k < rChars.length; k++) {
          const rCh = rChars[k]!;
          const rAdv = charInlineAdvance(rCh, rubyFontSize);
          const rx =
            writingMode === 'horizontal-tb'
              ? rPos
              : verticalOriginX -
                (lineIdx + 1) * lineStep +
                (lineStep - fontSize) * 0.5 +
                fontSize +
                rubyFontSize * 0.1;
          const ry =
            writingMode === 'horizontal-tb'
              ? lineIdx * lineStep - rubyFontSize * 1.05
              : rPos;
          glyphs.push({
            char: rCh,
            kind: 'ruby',
            // Ruby becomes visible as soon as the first base character of its span appears
            sourceCharIndex: cluster.startChar,
            lineIndex: lineIdx,
            x: rx,
            y: ry,
            width: writingMode === 'horizontal-tb' ? rAdv : rubyFontSize,
            height: rubyFontSize,
            fontSize: rubyFontSize,
            rotation:
              writingMode === 'vertical-rl' && VERTICAL_ROTATED_CHARS.has(rCh)
                ? Math.PI * 0.5
                : 0,
            italicShear: 0,
            color: colorMap[cluster.startChar] ?? defaultColor,
          });
          rPos += rAdv;
        }
      }

      inlinePos += cluster.advance;
    }
  }

  return {
    plainText: parsed.plainText,
    totalChars,
    writingMode,
    locale,
    lineCount,
    boundsWidth: maxRight,
    boundsHeight: maxBottom,
    glyphs,
  };
}

/**
 * Pass 2: Returns only glyphs revealed by typewriter `visibleCount` without EVER mutating
 * or recomputing any glyph's `(x, y)` coordinates.
 */
export function sliceVisibleGlyphs(
  layout: TextLayoutResult,
  visibleCount: number,
): PositionedGlyph[] {
  const limit = Math.max(0, Math.floor(visibleCount));
  if (limit === 0) return [];
  if (limit >= layout.totalChars) return layout.glyphs.slice();
  const out: PositionedGlyph[] = [];
  for (let i = 0; i < layout.glyphs.length; i++) {
    const g = layout.glyphs[i]!;
    if (g.sourceCharIndex < limit) {
      out.push(g);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// MsdfTextPass (WebGPU instanced MSDF / SDF text & inline icon RenderPass)
// ---------------------------------------------------------------------------

export interface QueuedTextDraw {
  readonly layout: TextLayoutResult;
  readonly visibleCount: number;
  readonly x: number;
  readonly y: number;
  readonly z?: number;
  readonly atlas: MsdfFontAtlas;
  readonly outlineWidth?: number;
  readonly outlineColor?: readonly [number, number, number, number];
  /** Optional 3D world-space `viewProj * model` matrix (uses 2D orthographic projection when omitted). */
  readonly worldViewProj?: Mat4;
}

const GLYPH_INSTANCE_FLOATS = 16;
const GLYPH_INSTANCE_BYTES = GLYPH_INSTANCE_FLOATS * 4;

export class MsdfTextPass implements RenderPass {
  readonly name: string;
  enabled = true;
  order: number;

  private readonly queue: QueuedTextDraw[] = [];
  private readonly orthoMat = mat4();
  private readonly uniformData = new Float32Array(24); // mat4 (16) + vec4 pxRangeOutline (4) + vec4 outlineColor (4)
  private readonly instances = new InstanceScratch(GLYPH_INSTANCE_FLOATS, 512);
  private instanceBuffer: GrowingBuffer | null = null;

  private shader: GpuShaderHandle | null = null;
  private pipeline: GpuPipelineHandle | null = null;
  private sampler: GpuSamplerHandle | null = null;
  private uniformBuffer: GpuBufferHandle | null = null;
  private readonly bindGroups = new Map<GpuTextureHandle, GpuBindGroupHandle>();

  lastGlyphCount = 0;
  lastDrawCalls = 0;

  constructor(name = 'msdf-text', order = 300) {
    this.name = name;
    this.order = order;
  }

  addText(draw: QueuedTextDraw): void {
    this.queue.push(draw);
  }

  clear(): void {
    this.queue.length = 0;
  }

  setup(gpu: GpuDevice): void {
    this.shader = gpu.createShaderModule({ label: `${this.name}:shader`, code: MSDF_TEXT_WGSL });
    this.instanceBuffer = new GrowingBuffer(
      gpu,
      `${this.name}:instances`,
      GpuBufferUsage.VERTEX | GpuBufferUsage.COPY_DST,
    );
    this.sampler = gpu.createSampler({
      label: `${this.name}:sampler`,
      magFilter: 'linear',
      minFilter: 'linear',
    });
    this.uniformBuffer = gpu.createBuffer({
      label: `${this.name}:uniforms`,
      size: this.uniformData.byteLength,
      usage: GpuBufferUsage.UNIFORM | GpuBufferUsage.COPY_DST,
    });
    this.pipeline = gpu.createRenderPipeline({
      label: `${this.name}:pipeline`,
      shader: this.shader,
      vertexEntryPoint: 'vs_main',
      fragmentEntryPoint: 'fs_main',
      colorFormat: gpu.preferredFormat,
      blend: blendStateForMode('normal'),
      vertexBuffers: [
        {
          arrayStride: GLYPH_INSTANCE_BYTES,
          stepMode: 'instance',
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x4' },
            { shaderLocation: 1, offset: 16, format: 'float32x4' },
            { shaderLocation: 2, offset: 32, format: 'float32x4' },
            { shaderLocation: 3, offset: 48, format: 'float32x4' },
          ],
        },
      ],
    });
  }

  private getBindGroup(gpu: GpuDevice, texture: GpuTextureHandle): GpuBindGroupHandle {
    let bg = this.bindGroups.get(texture);
    if (bg !== undefined) return bg;
    bg = gpu.createBindGroup({
      label: `${this.name}:bg:${texture}`,
      pipeline: this.pipeline!,
      groupIndex: 0,
      entries: [
        { binding: 0, resource: { type: 'buffer', buffer: this.uniformBuffer! } },
        { binding: 1, resource: { type: 'texture', texture } },
        { binding: 2, resource: { type: 'sampler', sampler: this.sampler! } },
      ],
    });
    this.bindGroups.set(texture, bg);
    return bg;
  }

  execute(ctx: RenderPassContext): void {
    this.lastGlyphCount = 0;
    this.lastDrawCalls = 0;
    if (this.queue.length === 0) return;

    const { gpu, encoder, width, height } = ctx;
    mat4Ortho(this.orthoMat, 0, width, height, 0, -1, 1);

    const ranges: {
      draw: QueuedTextDraw;
      first: number;
      count: number;
    }[] = [];
    this.instances.reset();

    for (let d = 0; d < this.queue.length; d++) {
      const item = this.queue[d]!;
      const visible = sliceVisibleGlyphs(item.layout, item.visibleCount);
      if (visible.length === 0) continue;

      const first = this.instances.instanceCount;
      const z = item.z ?? 0;

      for (let gIdx = 0; gIdx < visible.length; gIdx++) {
        const g = visible[gIdx]!;
        const metric =
          g.kind === 'icon' && g.iconId
            ? (item.atlas.icons?.get(g.iconId) ?? item.atlas.defaultGlyph)
            : (item.atlas.glyphs.get(g.char) ?? item.atlas.defaultGlyph);
        const o = this.instances.alloc();
        this.instances.data[o + 0] = item.x + g.x;
        this.instances.data[o + 1] = item.y + g.y;
        this.instances.data[o + 2] = g.width;
        this.instances.data[o + 3] = g.height;
        this.instances.data[o + 4] = metric.u0;
        this.instances.data[o + 5] = metric.v0;
        this.instances.data[o + 6] = metric.u1;
        this.instances.data[o + 7] = metric.v1;
        this.instances.data[o + 8] = g.color[0];
        this.instances.data[o + 9] = g.color[1];
        this.instances.data[o + 10] = g.color[2];
        this.instances.data[o + 11] = g.color[3];
        this.instances.data[o + 12] = g.rotation;
        this.instances.data[o + 13] = g.italicShear;
        this.instances.data[o + 14] = g.kind === 'icon' ? 1 : 0;
        this.instances.data[o + 15] = z;
      }

      ranges.push({ draw: item, first, count: visible.length });
    }

    this.lastGlyphCount = this.instances.instanceCount;
    if (this.lastGlyphCount === 0) {
      this.queue.length = 0;
      return;
    }

    const instanceBuffer = this.instanceBuffer!.upload(this.instances.view);

    const loadOp = ctx.clearedTargets.has(ctx.targetTexture) ? 'load' : 'clear';
    ctx.clearedTargets.add(ctx.targetTexture);

    const pass = encoder.beginRenderPass({
      label: this.name,
      colorAttachments: [
        {
          texture: ctx.targetTexture,
          loadOp,
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: 1 },
        },
      ],
    });
    pass.setPipeline(this.pipeline!);
    pass.setVertexBuffer(0, instanceBuffer);

    for (let i = 0; i < ranges.length; i++) {
      const r = ranges[i]!;
      const mat = r.draw.worldViewProj ?? this.orthoMat;
      const outlineColor = r.draw.outlineColor ?? [0, 0, 0, 1];
      this.uniformData.set(mat, 0);
      this.uniformData[16] = r.draw.atlas.pxRange;
      this.uniformData[17] = r.draw.outlineWidth ?? 0;
      this.uniformData[18] = outlineColor[3];
      this.uniformData[19] = 0;
      this.uniformData[20] = outlineColor[0];
      this.uniformData[21] = outlineColor[1];
      this.uniformData[22] = outlineColor[2];
      this.uniformData[23] = outlineColor[3];
      gpu.writeBuffer(this.uniformBuffer!, this.uniformData);

      pass.setBindGroup(0, this.getBindGroup(gpu, r.draw.atlas.texture));
      pass.draw(6, r.count, 0, r.first);
      this.lastDrawCalls += 1;
    }
    pass.end();
    this.queue.length = 0;
  }

  destroy(gpu: GpuDevice): void {
    if (this.uniformBuffer !== null) gpu.destroyBuffer(this.uniformBuffer);
    this.instanceBuffer?.destroy();
    if (this.sampler !== null) gpu.destroySampler(this.sampler);
    for (const bg of this.bindGroups.values()) gpu.destroyBindGroup(bg);
    this.bindGroups.clear();
  }
}

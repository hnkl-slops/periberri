import { parseArgumentList } from './argumentList.ts';
import type { PbtalkDiagnostic } from './ast.ts';

export interface SpanRange {
  start: number;
  end: number;
}

export interface RubySpan extends SpanRange {
  base: string;
  reading: string;
}

export interface ColorSpan extends SpanRange {
  color: string;
}

export interface SpeedSpan extends SpanRange {
  speed: number;
}

/** An argument of a text tag, as the script writes it. */
export interface TextTagArg {
  name: string;
  value: number | string | boolean;
  sourceOffset: number;
  sourceLength: number;
}

/** A part of a text inside `[~name]...[/~name]`, a tag that the game declares with `defineTextTag`. */
export interface TextTagSpan extends SpanRange {
  name: string;
  args: TextTagArg[];
  /** Of the opening tag. */
  sourceOffset: number;
  sourceLength: number;
}

export interface CueTrigger {
  name: string;
  charIndex: number;
  sourceOffset: number;
  sourceLength: number;
}

export interface TextRun {
  start: number;
  end: number;
  text: string;
  color?: string;
  speed?: number;
  em?: boolean;
  tcy?: boolean;
  ruby?: string;
}

export interface MarkupDiagnostic {
  offset: number;
  length: number;
  code: 'unclosed-tag' | 'mismatched-tag' | 'invalid-tag';
  message: string;
}

export interface ParsedMarkup {
  raw: string;
  plainText: string;
  plainLength: number;
  runs: TextRun[];
  rubies: RubySpan[];
  emphases: SpanRange[];
  tcys: SpanRange[];
  colors: ColorSpan[];
  speeds: SpeedSpan[];
  textTags: TextTagSpan[];
  waits: number[];
  cues: CueTrigger[];
  diagnostics: MarkupDiagnostic[];
}

interface OpenTag {
  /** The name between the brackets, which is `~name` for a tag of the game. */
  tag: 'ruby' | 'em' | 'tcy' | 'color' | 'speed' | `~${string}`;
  startChar: number;
  sourceOffset: number;
  sourceLength: number;
  param?: string;
  speedValue?: number;
  args?: TextTagArg[];
}

export function codePointLength(str: string): number {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
      }
    }
    count++;
  }
  return count;
}

export function sliceCodePoints(str: string, start: number, end?: number): string {
  const chars = Array.from(str);
  return chars.slice(start, end).join('');
}

function unquoteTagParam(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

interface TextTagHeader {
  /** Undefined when what follows the `~` is no name. */
  name?: string;
  args: TextTagArg[];
  length: number;
  problem?: string;
}

/** Reads the `[~name arg=1]` at `offset`. `fallbackLength` reaches to the first `]`, which may be inside a string. */
function readTextTag(raw: string, offset: number, fallbackLength: number): TextTagHeader {
  const written = raw.slice(offset, offset + fallbackLength);
  const head = /^\[\s*~([\p{L}_][\p{L}\p{N}_-]*)(?=[\s\]])/u.exec(written);
  if (!head) return { args: [], length: fallbackLength, problem: `Invalid name in the text tag "${written}"` };
  const name = head[1]!;
  const argsAt = offset + head[0].length;
  const problems: PbtalkDiagnostic[] = [];
  const { args, endPos } = parseArgumentList(raw.slice(argsAt), 1, 0, ']', problems);
  if (problems.length > 0) return { name, args: [], length: fallbackLength, problem: `${problems[0]!.message} of "${written}"` };
  const literals = args.flatMap(({ name: key, value, span }): TextTagArg[] =>
    key === undefined || value.kind === 'ident'
      ? []
      : [{ name: key, value: value.value, sourceOffset: argsAt + span.column, sourceLength: span.endColumn - span.column }],
  );
  return {
    name,
    args: literals,
    length: argsAt + endPos - offset,
    ...(literals.length < args.length
      ? { problem: `The arguments of "[~${name}]" are written as name=value, with a number, a "text", true or false` }
      : {}),
  };
}

/**
 * Tokenizes inline PeriBerri dialogue markup (`[wait]`, `[ruby=...]...[/ruby]`, `[em]...[/em]`,
 * `[tcy]...[/tcy]`, `[color=...]...[/color]`, `[speed=...]...[/speed]`, `[!cueName]`, and `[~name arg=1]...[/~name]`
 * for the tags of the game).
 * Produces stripped `plainText` for 2-pass kinsoku lookahead along with runs, spans, waits,
 * cue trigger character indices, and diagnostics for malformed/unclosed tags.
 */
export function parseInlineMarkup(raw: string): ParsedMarkup {
  const plainChars: string[] = [];
  const runs: TextRun[] = [];
  const rubies: RubySpan[] = [];
  const emphases: SpanRange[] = [];
  const tcys: SpanRange[] = [];
  const colors: ColorSpan[] = [];
  const speeds: SpeedSpan[] = [];
  const textTags: TextTagSpan[] = [];
  const waits: number[] = [];
  const cues: CueTrigger[] = [];
  const diagnostics: MarkupDiagnostic[] = [];
  const stack: OpenTag[] = [];

  let runStart = 0;
  let runChars: string[] = [];

  const currentStyle = (): {
    color?: string;
    speed?: number;
    em?: boolean;
    tcy?: boolean;
    ruby?: string;
  } => {
    let color: string | undefined;
    let speed: number | undefined;
    let em = false;
    let tcy = false;
    let ruby: string | undefined;
    for (let i = 0; i < stack.length; i++) {
      const entry = stack[i]!;
      if (entry.tag === 'color') color = entry.param;
      else if (entry.tag === 'speed') speed = entry.speedValue;
      else if (entry.tag === 'em') em = true;
      else if (entry.tag === 'tcy') tcy = true;
      else if (entry.tag === 'ruby') ruby = entry.param;
    }
    const style: {
      color?: string;
      speed?: number;
      em?: boolean;
      tcy?: boolean;
      ruby?: string;
    } = {};
    if (color !== undefined) style.color = color;
    if (speed !== undefined) style.speed = speed;
    if (em) style.em = true;
    if (tcy) style.tcy = true;
    if (ruby !== undefined) style.ruby = ruby;
    return style;
  };

  const flushRun = (): void => {
    if (runChars.length === 0) return;
    const text = runChars.join('');
    const end = runStart + runChars.length;
    const style = currentStyle();
    runs.push({
      start: runStart,
      end,
      text,
      ...style,
    });
    runStart = end;
    runChars = [];
  };

  const pushChar = (ch: string): void => {
    plainChars.push(ch);
    runChars.push(ch);
  };

  let i = 0;
  while (i < raw.length) {
    const ch = raw[i]!;

    // Escaped bracket \[ or \]
    if (ch === '\\' && i + 1 < raw.length && (raw[i + 1] === '[' || raw[i + 1] === ']')) {
      pushChar(raw[i + 1]!);
      i += 2;
      continue;
    }

    if (ch === '[') {
      const closeIdx = raw.indexOf(']', i + 1);
      if (closeIdx !== -1) {
        const inner = raw.slice(i + 1, closeIdx).trim();
        const tagLen = closeIdx - i + 1;

        if (inner === 'wait' || inner === 'wait/') {
          flushRun();
          waits.push(plainChars.length);
          i = closeIdx + 1;
          continue;
        }

        if (inner.startsWith('!')) {
          const cueName = inner.slice(1).trim();
          if (/^[\p{L}_][\p{L}\p{N}_-]*$/u.test(cueName)) {
            flushRun();
            cues.push({
              name: cueName,
              charIndex: plainChars.length,
              sourceOffset: i,
              sourceLength: tagLen,
            });
            i = closeIdx + 1;
            continue;
          }
          diagnostics.push({
            offset: i,
            length: tagLen,
            code: 'invalid-tag',
            message: `Invalid inline cue name: "[${inner}]"`,
          });
          i = closeIdx + 1;
          continue;
        }

        if (inner.startsWith('~')) {
          const { name, args, length, problem } = readTextTag(raw, i, tagLen);
          if (problem !== undefined) diagnostics.push({ offset: i, length, code: 'invalid-tag', message: problem });
          if (name !== undefined) {
            stack.push({ tag: `~${name}`, startChar: plainChars.length, sourceOffset: i, sourceLength: length, args });
          }
          i += length;
          continue;
        }

        // Closing tags: [/ruby], [/em], [/tcy], [/color], [/speed], [/~name]
        if (inner.startsWith('/')) {
          const closeName = inner.slice(1).trim();
          if (
            closeName === 'ruby' ||
            closeName === 'em' ||
            closeName === 'tcy' ||
            closeName === 'color' ||
            closeName === 'speed' ||
            closeName.startsWith('~')
          ) {
            flushRun();
            let matchIdx = -1;
            for (let s = stack.length - 1; s >= 0; s--) {
              if (stack[s]!.tag === closeName) {
                matchIdx = s;
                break;
              }
            }
            if (matchIdx === -1) {
              diagnostics.push({
                offset: i,
                length: tagLen,
                code: 'mismatched-tag',
                message: `Closing tag "[/${closeName}]" has no matching opening tag`,
              });
            } else {
              // Report any unclosed inner tags above matchIdx
              while (stack.length - 1 > matchIdx) {
                const unclosed = stack.pop()!;
                diagnostics.push({
                  offset: unclosed.sourceOffset,
                  length: unclosed.sourceLength,
                  code: 'unclosed-tag',
                  message: `Unclosed "[${unclosed.tag}]" tag before "[/${closeName}]"`,
                });
              }
              const opened = stack.pop()!;
              const start = opened.startChar;
              const end = plainChars.length;
              if (opened.tag === 'ruby') {
                rubies.push({
                  start,
                  end,
                  base: plainChars.slice(start, end).join(''),
                  reading: opened.param ?? '',
                });
              } else if (opened.tag === 'em') {
                emphases.push({ start, end });
              } else if (opened.tag === 'tcy') {
                tcys.push({ start, end });
              } else if (opened.tag === 'color') {
                colors.push({ start, end, color: opened.param ?? '' });
              } else if (opened.tag === 'speed') {
                speeds.push({ start, end, speed: opened.speedValue ?? 1 });
              } else {
                const { sourceOffset, sourceLength, args = [] } = opened;
                textTags.push({ name: opened.tag.slice(1), args, start, end, sourceOffset, sourceLength });
              }
            }
            i = closeIdx + 1;
            continue;
          }
        }

        // Opening tags
        if (inner === 'em' || inner === 'tcy') {
          flushRun();
          stack.push({
            tag: inner,
            startChar: plainChars.length,
            sourceOffset: i,
            sourceLength: tagLen,
          });
          i = closeIdx + 1;
          continue;
        }

        if (inner.startsWith('ruby=')) {
          flushRun();
          const reading = unquoteTagParam(inner.slice(5));
          if (reading.length === 0) {
            diagnostics.push({
              offset: i,
              length: tagLen,
              code: 'invalid-tag',
              message: 'Empty reading in [ruby=...] tag',
            });
          }
          stack.push({
            tag: 'ruby',
            startChar: plainChars.length,
            sourceOffset: i,
            sourceLength: tagLen,
            param: reading,
          });
          i = closeIdx + 1;
          continue;
        }

        if (inner.startsWith('color=')) {
          flushRun();
          const color = unquoteTagParam(inner.slice(6));
          if (color.length === 0) {
            diagnostics.push({
              offset: i,
              length: tagLen,
              code: 'invalid-tag',
              message: 'Empty value in [color=...] tag',
            });
          }
          stack.push({
            tag: 'color',
            startChar: plainChars.length,
            sourceOffset: i,
            sourceLength: tagLen,
            param: color,
          });
          i = closeIdx + 1;
          continue;
        }

        if (inner.startsWith('speed=')) {
          flushRun();
          const numStr = unquoteTagParam(inner.slice(6));
          const speedVal = Number(numStr);
          if (!Number.isFinite(speedVal) || speedVal <= 0) {
            diagnostics.push({
              offset: i,
              length: tagLen,
              code: 'invalid-tag',
              message: `Invalid speed multiplier in [speed=${numStr}]`,
            });
          }
          stack.push({
            tag: 'speed',
            startChar: plainChars.length,
            sourceOffset: i,
            sourceLength: tagLen,
            param: numStr,
            speedValue: Number.isFinite(speedVal) && speedVal > 0 ? speedVal : 1,
          });
          i = closeIdx + 1;
          continue;
        }
      }
    }

    // Consume one full Unicode code point
    const code = raw.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < raw.length) {
      const next = raw.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        pushChar(raw.slice(i, i + 2));
        i += 2;
        continue;
      }
    }
    pushChar(ch);
    i++;
  }

  flushRun();

  while (stack.length > 0) {
    const unclosed = stack.pop()!;
    diagnostics.push({
      offset: unclosed.sourceOffset,
      length: unclosed.sourceLength,
      code: 'unclosed-tag',
      message: `Unclosed "[${unclosed.tag}]" tag`,
    });
  }

  return {
    raw,
    plainText: plainChars.join(''),
    plainLength: plainChars.length,
    runs,
    rubies,
    emphases,
    tcys,
    colors,
    speeds,
    textTags,
    waits,
    cues,
    diagnostics,
  };
}

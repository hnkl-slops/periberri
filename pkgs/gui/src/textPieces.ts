/**
 * The text of a `Text` that is typed or has tags, cut into the pieces it is drawn in. Lines are broken for the whole text,
 * so what is shown already stays in its place while more appears. A letter in a tag is a piece of its own that moves.
 */

import { FixedLoop, type TaggedText, type TextLetter, type TextTagDef } from '@periberri/core';
import { loadedFontsVersion } from './fontLoading.ts';
import { measureTextWidth, wrapTextWithin, type MeasureTextOptions } from './layout.ts';
import type { GuiTextPiece, GuiTextTagSpan, TextAlign } from './types.ts';

export interface TextPiecesLayout extends MeasureTextOptions {
  /** The size of the box of the text, without its padding. */
  readonly width: number;
  readonly height: number;
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly align: TextAlign;
}

type MutablePiece = { -readonly [Key in keyof GuiTextPiece]: GuiTextPiece[Key] };
type PlacedLetter = { -readonly [Key in keyof TextLetter]: TextLetter[Key] };

/** What is between a pair of tags, with how far its motion is. */
interface Run extends TaggedText<any> {
  readonly def: TextTagDef<any, any>;
  readonly args: Record<string, number | string | boolean>;
  readonly span: GuiTextTagSpan;
  /** Those that are not shown yet as well. */
  readonly allLetters: PlacedLetter[];
  readonly letters: TextLetter[];
  readonly loop: FixedLoop;
  seconds: number;
  completeSeconds: number;
  width: number;
  height: number;
}

/** A stretch of a line without a tag, or one letter in tags. */
interface Stretch {
  /** Characters that are drawn as one, with the code point of the text where each starts. */
  readonly clusters: { readonly text: string; readonly start: number }[];
  readonly x: number;
  readonly y: number;
  readonly motions: readonly { readonly run: Run; readonly letter: PlacedLetter }[];
}

/** The problems that were told, since scripts repeat their tags. */
const toldProblems = new Set<string>();

function tellOnce(problem: string): void {
  if (toldProblems.has(problem)) return;
  toldProblems.add(problem);
  console.warn(problem);
}

/** The arguments of the script over the defaults of the game, without those that the tag cannot use. */
function resolveArgs({ name, args: defaults }: TextTagDef<any, any>, given: GuiTextTagSpan['args']): Run['args'] {
  const args: Run['args'] = { ...defaults };
  for (const { name: key, value } of given) {
    if (typeof value === typeof args[key]) args[key] = value;
    else tellOnce(`The text tag "[~${name}]" cannot use ${key}=${JSON.stringify(value)}.`);
  }
  return args;
}

/** Splits a line into code points, and keeps marks, skin tones and joined emoji with the character they belong to. */
function splitClusters(line: string): string[] {
  const clusters: string[] = [];
  for (const char of line) {
    const last = clusters.at(-1);
    if (last !== undefined && (/^[\p{M}\u200d\u{1f3fb}-\u{1f3ff}]$/u.test(char) || last.endsWith('\u200d'))) {
      clusters[clusters.length - 1] = last + char;
    } else {
      clusters.push(char);
    }
  }
  return clusters;
}

export class TextPieces {
  /** What is drawn now. */
  pieces: readonly GuiTextPiece[] = [];
  private readonly declared: ReadonlyMap<string, TextTagDef<any, any>>;
  private textKey = '';
  private text = '';
  private chars: readonly string[] = [];
  private visibleChars = 0;
  private layoutKey = '';
  private stretches: readonly Stretch[] = [];
  private motions: readonly { readonly piece: MutablePiece; readonly by: Stretch['motions'] }[] = [];
  private runs: readonly Run[] = [];

  constructor(declared: ReadonlyMap<string, TextTagDef<any, any>>) {
    this.declared = declared;
  }

  get visibleText(): string {
    return this.chars.slice(0, this.visibleChars).join('');
  }

  /** Takes the text as it is now. The motions begin again with another text, and when less of it is shown than before. */
  setText(text: string, tags: readonly GuiTextTagSpan[], visibleChars: number): void {
    const textKey = JSON.stringify([text, tags]);
    const visible = Math.max(0, Math.floor(visibleChars));
    if (textKey !== this.textKey || visible < this.visibleChars) {
      this.textKey = textKey;
      this.text = text;
      this.chars = Array.from(text);
      this.layoutKey = '';
      this.runs = tags.flatMap((span) => this.startRun(span));
    }
    this.visibleChars = Math.min(visible, this.chars.length);
  }

  private startRun(span: GuiTextTagSpan): Run[] {
    const def = this.declared.get(span.name);
    if (!def) {
      tellOnce(`No defineTextTag declares the text tag "[~${span.name}]", so its text stands still.`);
      return [];
    }
    return [
      {
        def,
        args: resolveArgs(def, span.args),
        span,
        allLetters: [],
        letters: [],
        loop: new FixedLoop(),
        seconds: 0,
        completeSeconds: 0,
        width: 0,
        height: 0,
        state: def.createState?.(),
      },
    ];
  }

  /** Puts the pieces where the box has room for them. */
  place(layout: TextPiecesLayout): void {
    const layoutKey = JSON.stringify([layout, loadedFontsVersion()]);
    if (layoutKey !== this.layoutKey) {
      this.layoutKey = layoutKey;
      for (const run of this.runs) {
        run.width = layout.width;
        run.height = layout.height;
      }
      this.stretches = this.layOut(layout);
    }

    const pieces: MutablePiece[] = [];
    const motions: { piece: MutablePiece; by: Stretch['motions'] }[] = [];
    for (const { clusters, x, y, motions: by } of this.stretches) {
      const text = clusters.flatMap((cluster) => (cluster.start < this.visibleChars ? [cluster.text] : [])).join('');
      if (text === '') continue;
      const piece = { text, x, y, centerX: by[0]?.letter.x ?? x, offsetX: 0, offsetY: 0, angle: 0 };
      pieces.push(piece);
      if (by.length === 0) continue;
      motions.push({ piece, by });
      for (const { run, letter } of by) if (letter.index === run.letters.length) run.letters.push(letter);
    }
    this.pieces = pieces;
    this.motions = motions;
    this.moveLetters();
  }

  private layOut(layout: TextPiecesLayout): Stretch[] {
    const { width, fontSize, lineHeight, align } = layout;
    const measure = (segment: string): number => measureTextWidth(segment, fontSize, layout);
    const stretches: Stretch[] = [];
    const letterCounts = new Map<Run, number>();
    let at = 0;
    wrapTextWithin(this.text, width, fontSize, layout).forEach((line, lineIndex) => {
      const free = align === 'left' ? 0 : width - measure(line);
      const lineX = align === 'center' ? free / 2 : free;
      const y = (lineIndex + 0.5) * lineHeight;
      let before = '';
      let isPlain = false;
      for (const text of splitClusters(line)) {
        const [first] = text;
        // A line lacks the white space at its break, and nothing else of the text.
        while (this.chars[at] !== first) at += 1;
        const start = at;
        at += Array.from(text).length;
        const runs = this.runs.filter(({ span }) => start >= span.start && start < span.end);
        const isSpace = text.trim() === '';
        if (runs.length === 0 && isPlain) {
          stretches.at(-1)!.clusters.push({ text, start });
        } else if (runs.length === 0 || !isSpace) {
          const letterWidth = measure(text);
          const x = lineX + measure(before + text) - letterWidth;
          const motions = runs.map((run) => {
            const index = letterCounts.get(run) ?? 0;
            letterCounts.set(run, index + 1);
            // A motion in progress keeps the letters it knows when the box changes.
            const letter = (run.allLetters[index] ??= { char: text, index, x: 0, y: 0 });
            letter.x = x + letterWidth / 2;
            letter.y = y;
            return { run, letter };
          });
          stretches.push({ clusters: [{ text, start }], x, y, motions });
        }
        isPlain = runs.length === 0;
        before += text;
      }
    });
    return stretches;
  }

  /** Lets the time of the motions pass. */
  advance(dt: number): void {
    if (this.motions.length === 0) return;
    for (const run of this.runs) {
      if (run.letters.length === 0) continue;
      run.seconds += dt;
      if (this.visibleChars === this.chars.length) run.completeSeconds += dt;
      const { step } = run.def;
      if (step) run.loop.step(dt, (fixedDt) => step(run, run.args, fixedDt));
    }
    this.moveLetters();
  }

  private moveLetters(): void {
    for (const { piece, by } of this.motions) {
      piece.offsetX = 0;
      piece.offsetY = 0;
      piece.angle = 0;
      for (const { run, letter } of by) {
        const { x = 0, y = 0, angle = 0 } = run.def.move(letter, run.args, run);
        piece.offsetX += x;
        piece.offsetY += y;
        piece.angle += angle;
      }
    }
  }
}

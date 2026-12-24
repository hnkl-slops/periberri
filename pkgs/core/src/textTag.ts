/**
 * `defineTextTag` declares a tag that scripts write around a part of a line, as in `[~wave]...[/~wave]`. A tag only says
 * where its letters go, so it needs neither the script that uses it nor the GUI that draws it.
 */

/** Lengths are in layout units, measured from the top left corner of the text. */
export interface TextLetter {
  readonly char: string;
  /** Counted from the first letter in the tag, without white space. */
  readonly index: number;
  /** The middle of the letter where the layout puts it. */
  readonly x: number;
  readonly y: number;
}

/** What the letters inside one pair of tags have in common. */
export interface TaggedText<State = undefined> {
  /** The letters that are shown so far. */
  readonly letters: readonly TextLetter[];
  /** Seconds since the first of these letters appeared. */
  readonly seconds: number;
  /** Seconds since the whole text was shown, with what is outside the tag. 0 until then. */
  readonly completeSeconds: number;
  /** The size of the box of the text. */
  readonly width: number;
  readonly height: number;
  /** What `createState` returned. */
  readonly state: State;
}

/** How far a letter is from its place. Tags inside each other add up. */
export interface LetterOffset {
  readonly x?: number;
  readonly y?: number;
  /** Clockwise, in radians, around the middle of the letter. */
  readonly angle?: number;
}

export type TextTagArgs = Readonly<Record<string, number | string | boolean>>;

export interface TextTagConfig<Args extends TextTagArgs, State> {
  readonly name: string;
  /** The arguments that a script may give, with the values for those it leaves out. */
  readonly args?: Args;
  /** Makes what `step` keeps between its calls. It is called each time a text begins. */
  readonly createState?: () => State;
  /** Runs 60 times a second, for motions in which a letter depends on where it was or on other letters. */
  readonly step?: (text: TaggedText<State>, args: Args, dt: number) => void;
  /** Runs for every letter in each frame. */
  readonly move: (letter: TextLetter, args: Args, text: TaggedText<State>) => LetterOffset;
}

export interface TextTagDef<Args extends TextTagArgs = TextTagArgs, State = undefined>
  extends TextTagConfig<Args, State> {
  readonly args: Args;
}

export function defineTextTag<Args extends TextTagArgs = {}, State = undefined>(
  config: TextTagConfig<Args, State>,
): TextTagDef<Args, State> {
  return { ...config, args: config.args ?? ({} as Args) };
}

import { afterEach, describe, expect, it, vi } from 'vitest';
import { WorldStore, defineTextTag, type TextTagDef } from '@periberri/core';
import { GuiRoot, Text, type GuiTextTagSpan, type TextProps } from './index.ts';

const FRAME = 1 / 60;

const lift = defineTextTag({
  name: 'lift',
  args: { by: 10 },
  move: ({ index }, { by }, { seconds, completeSeconds }) => ({ x: completeSeconds, y: -by - index, angle: seconds }),
});
const turn = defineTextTag({ name: 'turn', move: () => ({ y: 100, angle: 5 }) });

/** Falls by one for each step. */
const sink = defineTextTag({
  name: 'sink',
  createState: () => ({ depth: 0 }),
  step: ({ state }) => {
    state.depth += 1;
  },
  move: (_letter, _args, { state }) => ({ y: state.depth }),
});

const tag = (name: string, start: number, end: number, args: Record<string, number | string> = {}): GuiTextTagSpan => ({
  name,
  start,
  end,
  args: Object.entries(args).map(([key, value]) => ({ name: key, value })),
});

function openText(textTags: readonly TextTagDef<any, any>[] = [lift, turn, sink]) {
  const root = new GuiRoot({ store: new WorldStore(), textTags });
  const show = (text: string, props: TextProps, dt = 0) => {
    root.mount(<Text id="line" {...props}>{text}</Text>);
    return draw(dt);
  };
  const draw = (dt: number) => {
    const [command] = root.render(dt);
    if (command?.kind !== 'text') throw new Error('No text is drawn');
    return { ...command, pieces: command.pieces?.map((piece) => ({ ...piece })) };
  };
  return { root, show, draw };
}

afterEach(() => vi.restoreAllMocks());

describe('a text without tags', () => {
  it('is drawn as before', () => {
    const { show } = openText();
    expect(show('abc', {}).pieces).toBeUndefined();
    expect(show('abc', { tags: [] }).pieces).toBeUndefined();
  });
});

describe('a text that is typed', () => {
  it('keeps every word on the line it has in the whole text', () => {
    const { show } = openText();
    const style = { width: 100, fontSize: 10 };
    const text = 'one two three four';
    const whole = show(text, { style, visibleChars: text.length }).pieces!;
    expect(whole.map((piece) => piece.text)).toEqual(['one two three', 'four']);
    // Alone, "fo" would have room on the first line.
    const typed = show(text, { style, visibleChars: 16 });
    expect(typed.text).toBe('one two three fo');
    expect(typed.pieces!.map((piece) => [piece.text, piece.x, piece.y])).toEqual([
      ['one two three', whole[0]!.x, whole[0]!.y],
      ['fo', whole[1]!.x, whole[1]!.y],
    ]);
  });

  it('does not move what is centered while more appears', () => {
    const { show } = openText();
    const props = { style: { width: 200 }, align: 'center' } as const;
    const { x } = show('abcdef', { ...props, visibleChars: 1 }).pieces![0]!;
    expect(x).toBeGreaterThan(0);
    expect(show('abcdef', { ...props, visibleChars: 5 }).pieces![0]!.x).toBe(x);
  });
});

describe('a text with tags', () => {
  it('cuts out the letters in the tag, and gives the motion its arguments', () => {
    const { show } = openText();
    const { pieces } = show('ab cd', { tags: [tag('lift', 1, 4, { by: 3 })] });
    expect(pieces!.map(({ text, offsetY }) => [text, offsetY || 0])).toEqual([['a', 0], ['b', -3], ['c', -4], ['d', 0]]);
    const [a, b, c, d] = pieces!;
    expect(b!.x).toBeGreaterThan(a!.x);
    expect(c!.x - b!.x).toBeGreaterThan(b!.x - a!.x);
    expect(d!.x).toBeGreaterThan(c!.x);
  });

  it('uses the defaults that the game has now', () => {
    const { show } = openText([{ ...lift, args: { by: 50 } }]);
    expect(show('a', { tags: [tag('lift', 0, 1)] }).pieces![0]!.offsetY).toBe(-50);
  });

  it('adds up tags inside each other', () => {
    const { show } = openText();
    const { pieces } = show('ab', { tags: [tag('lift', 0, 2), tag('turn', 1, 2)] });
    expect(pieces!.map(({ offsetY }) => offsetY)).toEqual([-10, 89]);
  });

  it('counts the time from the first letter of the tag, and separately from the end of the text', () => {
    const { show, draw } = openText();
    const tags = [tag('lift', 1, 2)];
    show('abc', { tags, visibleChars: 1 }, 1);
    show('abc', { tags, visibleChars: 2 }, 0.1);
    let moving = draw(0.1).pieces![1]!;
    expect(moving.angle).toBeCloseTo(0.2);
    expect(moving.offsetX).toBe(0);
    show('abc', { tags, visibleChars: 3 }, 0.1);
    moving = draw(0.1).pieces![1]!;
    expect(moving.angle).toBeCloseTo(0.4);
    expect(moving.offsetX).toBeCloseTo(0.2);
  });

  it('goes on without rendering the components again', () => {
    const { root, show, draw } = openText();
    show('a', { tags: [tag('sink', 0, 1)] });
    const renders = root.getRenderCount();
    for (let i = 0; i < 30; i++) draw(FRAME);
    expect(draw(0).pieces![0]!.offsetY).toBeGreaterThanOrEqual(29);
    expect(root.getRenderCount()).toBe(renders);
  });

  it('begins again with another line, with the same line, and after it was gone', () => {
    const { root, show, draw } = openText();
    const tags = [tag('sink', 0, 1)];
    const sinkFor = (frames: number) => {
      for (let i = 0; i < frames; i++) draw(FRAME);
    };
    show('ab', { tags, visibleChars: 2 });
    sinkFor(10);
    expect(show('cd', { tags, visibleChars: 1 }).pieces![0]!.offsetY).toBe(0);
    sinkFor(10);
    expect(show('cd', { tags, visibleChars: 2 }).pieces![0]!.offsetY).toBeGreaterThan(8);
    expect(show('cd', { tags, visibleChars: 1 }).pieces![0]!.offsetY).toBe(0);
    sinkFor(10);
    root.unmount();
    expect(root.movingTexts.size).toBe(0);
    expect(show('cd', { tags, visibleChars: 2 }).pieces![0]!.offsetY).toBe(0);
  });

  it('keeps an emoji of several characters in one piece', () => {
    const { show } = openText();
    const { pieces } = show('👩‍💻が', { tags: [tag('lift', 0, 4)] });
    expect(pieces!.map(({ text }) => text)).toEqual(['👩‍💻', 'が']);
  });

  it('shows the text of a tag it does not know, and tells of it once', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { show, draw } = openText();
    const { pieces } = show('abc', { tags: [tag('gone', 1, 2)] });
    expect(pieces).toMatchObject([{ text: 'abc', offsetX: 0, offsetY: 0, angle: 0 }]);
    draw(FRAME);
    show('abcd', { tags: [tag('gone', 1, 2)] }, FRAME);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain('[~gone]');
  });

  it('keeps the default for a value it cannot use', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { show } = openText();
    expect(show('a', { tags: [tag('lift', 0, 1, { by: 'far', size: 2 })] }).pieces![0]!.offsetY).toBe(-10);
    expect(warn).toHaveBeenCalledTimes(2);
  });
});

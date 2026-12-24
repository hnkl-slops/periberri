import { describe, expect, it } from 'vitest';
import { addToFontList, formatFontList, parseFontList } from './fontFamilies.ts';

describe('lists of fonts', () => {
  it('are read from CSS and written back', () => {
    const css = '"Klee", "UD Digi Kyokasho N-R", cursive';
    expect(parseFontList(css)).toEqual(['Klee', 'UD Digi Kyokasho N-R', 'cursive']);
    expect(formatFontList(parseFontList(css))).toBe(css);
    expect(parseFontList("Georgia, 'A, B',serif, Georgia")).toEqual(['Georgia', 'A, B', 'serif']);
    expect(parseFontList('')).toEqual([]);
  });

  it('take a new font before the generic one', () => {
    expect(addToFontList(['Klee', 'cursive'], 'Meiryo')).toEqual(['Klee', 'Meiryo', 'cursive']);
    expect(addToFontList(['Klee'], 'serif')).toEqual(['Klee', 'serif']);
  });
});

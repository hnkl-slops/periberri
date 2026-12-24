import { describe, expect, it } from 'vitest';
import { placeButtons, placeTitle } from './titleBarLayout.ts';

/** Every letter is 10 wide. */
const measure = (text: string) => [...text].length * 10;

describe('placeTitle', () => {
  it('puts the icon and the title in the middle of the window, whatever the buttons are', () => {
    const macos = placeTitle('macos', 1000, 'Arena', true, measure);
    expect(macos).toEqual({ iconX: 464, textX: 486, text: 'Arena' });
    expect(placeTitle('windows', 1000, 'Arena', true, measure)).toEqual(macos);
    expect(placeTitle('gnome', 1000, 'Arena', false, measure)).toEqual({ iconX: 475, textX: 475, text: 'Arena' });
  });

  it('moves a long title aside before it shortens it', () => {
    // From 12 to 850 of 1000 is free.
    expect(placeTitle('windows', 1000, 'x'.repeat(80), false, measure)).toEqual({ iconX: 50, textX: 50, text: 'x'.repeat(80) });
    const { text, textX } = placeTitle('windows', 1000, 'x'.repeat(90), false, measure)!;
    expect(text).toBe(`${'x'.repeat(82)}…`);
    expect(textX).toBeGreaterThanOrEqual(12);
    expect(textX + measure(text)).toBeLessThanOrEqual(850);
  });

  it('does not cut a letter apart, and gives up where there is no room', () => {
    expect(placeTitle('windows', 212, '👩‍🚀👩‍🚀👩‍🚀', false, (text) => [...new Intl.Segmenter().segment(text)].length * 20)?.text).toBe('👩‍🚀…');
    expect(placeTitle('windows', 150, 'Arena', true, measure)).toBeNull();
  });
});

describe('placeButtons', () => {
  it('puts the buttons at the right edge, and leaves those of macOS to the system', () => {
    expect(placeButtons('windows', 1000).map(({ button, x }) => [button, x])).toEqual([['minimize', 862], ['maximize', 908], ['close', 954]]);
    expect(placeButtons('gnome', 1000)).toEqual([{ button: 'close', x: 962 }]);
    expect(placeButtons('macos', 1000)).toEqual([]);
  });
});

import { describe, expect, it } from 'vitest';
import { buildFontFile } from './fontFile.fixture.ts';
import { readFontInfo } from './fontFile.ts';

describe('readFontInfo', () => {
  it('reads the family, the weight and the style', () => {
    expect(readFontInfo(buildFontFile({ names: { 1: 'Pbtalk Hand' }, weight: 600, italic: true }))).toEqual({
      family: 'Pbtalk Hand',
      weight: '600',
      style: 'italic',
      isRestricted: false,
    });
  });

  it('prefers the family that has no weight in it', () => {
    expect(readFontInfo(buildFontFile({ names: { 1: 'Pbtalk Hand SemiBold', 16: 'Pbtalk Hand' } }))?.family).toBe('Pbtalk Hand');
  });

  it('gives both ends of the weights of a variable font', () => {
    expect(readFontInfo(buildFontFile({ names: { 1: 'Pbtalk' }, weights: [100, 900] }))?.weight).toBe('100 900');
  });

  it('tells a font that must not be shipped', () => {
    expect(readFontInfo(buildFontFile({ names: { 1: 'Pbtalk' }, embedding: 2 }))?.isRestricted).toBe(true);
  });

  it('returns null for what is no font, and for one that is cut off', () => {
    expect(readFontInfo(new TextEncoder().encode('wOF2 and so on'))).toBeNull();
    expect(readFontInfo(new Uint8Array())).toBeNull();
    expect(readFontInfo(buildFontFile({ names: { 1: 'Pbtalk' } }).slice(0, 40))).toBeNull();
  });
});

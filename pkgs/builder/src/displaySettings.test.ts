import { describe, expect, it } from 'vitest';
import { checkDisplaySettings, decodeDisplaySettings, parseAspectRatio } from './displaySettings.ts';

describe('display settings', () => {
  it('fills the window and turns freely when nothing is set', () => {
    const settings = { mobile: { orientation: 'any' }, desktop: { aspectRatio: '', letterboxColor: '#000000', titleBar: 'immersive' } };
    expect(decodeDisplaySettings(undefined)).toEqual(settings);
    expect(checkDisplaySettings(undefined)).toEqual([]);
    expect(checkDisplaySettings(settings).map(({ path }) => path.at(-1))).toEqual(['letterboxColor']);
  });

  it('reads what is set', () => {
    const display = { mobile: { orientation: 'landscape' }, desktop: { aspectRatio: '16:9', letterboxColor: '#10182F', titleBar: 'reserved' } };
    expect(decodeDisplaySettings(display)).toEqual(display);
    expect(checkDisplaySettings(display)).toEqual([]);
  });

  it('leaves out values of another form and tells them', () => {
    const display = { mobile: { orientation: 'sideways' }, desktop: { aspectRatio: '16/9', letterboxColor: 'red', titleBar: 'none' } };
    expect(decodeDisplaySettings(display)).toEqual(decodeDisplaySettings(undefined));
    expect(checkDisplaySettings(display).map(({ path }) => path.join('.'))).toEqual([
      'display.mobile.orientation',
      'display.desktop.aspectRatio',
      'display.desktop.letterboxColor',
      'display.desktop.titleBar',
    ]);
  });

  it('takes the width of a ratio over its height', () => {
    expect(parseAspectRatio('16:9')).toBeCloseTo(16 / 9);
    expect(parseAspectRatio('2.39:1')).toBeCloseTo(2.39);
    for (const text of ['0:9', '16:0', '16', 'a:b', '']) expect(parseAspectRatio(text)).toBeNull();
  });
});

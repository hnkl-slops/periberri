import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeDisplaySettings, type DisplaySettings } from '../../builder/src/displaySettings.ts';

const { gameScreenStyle, lockOrientationInFullscreen } = (await import(new URL('./gameScreen.mjs', import.meta.url).href)) as {
  gameScreenStyle: (display: DisplaySettings) => string;
  lockOrientationInFullscreen: (box: unknown, orientation: string) => void;
};
const { bundleProjectPreview } = (await import(new URL('./bundleProjectPreview.mjs', import.meta.url).href)) as {
  bundleProjectPreview: (req: {
    projectDir: string;
    overlayFiles: { path: string; content: string }[];
    packAssets: boolean;
  }) => Promise<{ html: string }>;
};

describe('gameScreenStyle', () => {
  it('leaves the canvas over the whole page without settings', () => {
    expect(gameScreenStyle(decodeDisplaySettings(undefined))).not.toContain('@media');
  });

  it('gives the canvas the aspect ratio and the box the color of the bars, except on phones', () => {
    const style = gameScreenStyle(decodeDisplaySettings({ desktop: { aspectRatio: '4:2', letterboxColor: '#102030' } }));
    const [, onDesktop] = style.split('@media not (pointer: coarse)');
    expect(onDesktop).toContain('background: #102030');
    expect(onDesktop).toContain('min(100vw, 100vh * 2)');
    expect(onDesktop).toContain('min(100vh, 100vw / 2)');
  });

  it.each([
    ['landscape', 'portrait'],
    ['portrait', 'landscape'],
  ])('asks to turn a phone for %s while it is in %s', (orientation, wrong) => {
    const style = gameScreenStyle(decodeDisplaySettings({ mobile: { orientation } }));
    expect(style).toContain(`(pointer: coarse) and (orientation: ${wrong})`);
  });
});

describe('lockOrientationInFullscreen', () => {
  afterEach(() => vi.unstubAllGlobals());

  function enterFullscreen({ orientation = 'landscape', isCoarse = true, isBox = true, screen = {} as object }): void {
    const box = {};
    const doc = Object.assign(new EventTarget(), { fullscreenElement: isBox ? box : null });
    vi.stubGlobal('document', doc);
    vi.stubGlobal('window', { screen });
    vi.stubGlobal('matchMedia', () => ({ matches: isCoarse }));
    lockOrientationInFullscreen(box, orientation);
    doc.dispatchEvent(new Event('fullscreenchange'));
  }

  it.each([
    ['landscape', 'landscape'],
    ['portrait', 'portrait-primary'],
  ])('locks a phone for %s to %s, also when the browser refuses', async (orientation, locked) => {
    const lock = vi.fn(() => Promise.reject(new Error('not supported')));
    enterFullscreen({ orientation, screen: { orientation: { lock } } });
    expect(lock.mock.calls).toEqual([[locked]]);
  });

  it('locks nothing with a mouse, on leaving fullscreen, or in a browser without locks', () => {
    const lock = vi.fn(() => Promise.resolve());
    enterFullscreen({ isCoarse: false, screen: { orientation: { lock } } });
    enterFullscreen({ isBox: false, screen: { orientation: { lock } } });
    expect(lock).not.toHaveBeenCalled();
    enterFullscreen({ screen: {} });
    enterFullscreen({ screen: { orientation: {} } });
  });
});

it('gives the page the settings of a periberri.yaml that is not saved yet', async () => {
  const { html } = await bundleProjectPreview({
    projectDir: path.join(tmpdir(), 'periberri-display-not-on-disk'),
    overlayFiles: [
      {
        path: 'periberri.yaml',
        content: "entryScript: src/main.ts\ndisplay:\n  mobile:\n    orientation: landscape\n  desktop:\n    aspectRatio: '4:2'\n",
      },
      { path: 'src/main.ts', content: "import { defineGame } from '@periberri/core';\nexport default defineGame({ setup() {} });" },
    ],
    packAssets: false,
  });
  expect(html).toContain('min(100vw, 100vh * 2)');
  expect(html).toContain('lockOrientationInFullscreen(gameScreen, "landscape")');
});

import { describe, expect, it } from 'vitest';
import { WorldStore } from '@periberri/core';
import { HeadlessGpuDevice } from '@periberri/hal';
import { GpuGuiRenderer, GuiRoot, Text, type GuiTextRasterizer } from './index.ts';

// Stands in for `document.fonts`. It is installed before anything here reads the fonts version.
const fonts = new EventTarget();
(globalThis as { fonts?: EventTarget }).fonts = fonts;
const finishFontLoad = (): void => {
  fonts.dispatchEvent(new Event('loadingdone'));
};

/** Every line is one opaque pixel per character. */
function countingRasterizer(): GuiTextRasterizer & { rasterized: string[] } {
  const rasterized: string[] = [];
  return {
    rasterized,
    measure: (text, font) => text.length * font.size,
    rasterize(text, font) {
      rasterized.push(text);
      return {
        format: 'coverage',
        data: new Uint8Array(text.length).fill(255),
        width: text.length,
        height: 1,
        left: 0,
        top: -font.size * 0.5,
        advance: text.length * font.size,
      };
    },
  };
}

describe('web font loading', () => {
  it('lays the GUI out again once fonts finish loading', () => {
    const gui = new GuiRoot({ store: new WorldStore(), viewportWidth: 200, viewportHeight: 100 });
    gui.mount(<Text>hello</Text>);
    gui.render();
    gui.render();
    expect(gui.getRenderCount()).toBe(1);

    finishFontLoad();
    gui.render();
    expect(gui.getRenderCount()).toBe(2);
  });

  it('rasterizes cached text again once fonts finish loading, and frees the old lines', () => {
    const gpu = new HeadlessGpuDevice(200, 100);
    const rasterizer = countingRasterizer();
    const renderer = new GpuGuiRenderer(gpu, { textRasterizer: rasterizer });
    const gui = new GuiRoot({ store: new WorldStore(), viewportWidth: 200, viewportHeight: 100, renderTarget: renderer });
    gui.mount(<Text>hello</Text>);
    gui.render();
    gui.render();
    expect(rasterizer.rasterized).toEqual(['hello']);

    finishFontLoad();
    gui.render();
    expect(rasterizer.rasterized).toEqual(['hello', 'hello']);
    const lines = [...gpu.textures.values()].filter((texture) => texture.desc.label === 'gui-text');
    expect(lines.map((texture) => texture.destroyed)).toEqual([true, false]);
  });

  it('tells the game until it stops listening', () => {
    let calls = 0;
    const stop = new GpuGuiRenderer(new HeadlessGpuDevice(10, 10)).onFontsLoaded(() => calls++);
    finishFontLoad();
    stop();
    finishFontLoad();
    expect(calls).toBe(1);
  });
});

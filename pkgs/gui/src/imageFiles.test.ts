import { AssetKind, buildPak } from '@periberri/asset';
import { setAssetStorage } from '@periberri/core';
import { HeadlessGpuDevice, MemoryAssetStorage } from '@periberri/hal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GpuGuiRenderer } from './index.ts';
import type { GuiDrawCommand } from './types.ts';

const FRAME = 'content/main/assets/images/frame.png';
/** One red pixel. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
  'base64',
);

function openRenderer() {
  const storage = new MemoryAssetStorage();
  storage.registerPak('boot.pak', buildPak([{ logicalPath: FRAME, kind: AssetKind.Texture, data: PNG }]));
  setAssetStorage(storage);
  const readPak = vi.spyOn(storage, 'readPak');
  const gpu = new HeadlessGpuDevice(100, 100);
  const renderer = new GpuGuiRenderer(gpu);
  const countDraws = (texture: string) => {
    const command: GuiDrawCommand = {
      kind: 'nineSlice', x: 0, y: 0, width: 50, height: 50, texture, slices: [0, 0, 0, 0], tint: [1, 1, 1, 1], opacity: 1, zIndex: 0,
    };
    renderer.submitGuiCommands([command], 100, 100);
    const before = gpu.submittedCommands.filter(({ op }) => op === 'draw').length;
    renderer.render();
    return gpu.submittedCommands.filter(({ op }) => op === 'draw').length - before;
  };
  return { gpu, renderer, readPak, countDraws };
}

afterEach(() => vi.restoreAllMocks());

describe('a picture named by its path', () => {
  it('is loaded from the packed assets once, and freed with the renderer', async () => {
    const { gpu, renderer, readPak, countDraws } = openRenderer();
    expect(countDraws(FRAME)).toBe(0);
    await vi.waitFor(() => expect(countDraws(FRAME)).toBe(1));
    expect(readPak).toHaveBeenCalledTimes(1);

    const picture = [...gpu.textures.values()].find(({ desc }) => desc.label === FRAME)!;
    expect(picture.destroyed).toBe(false);
    renderer.destroy();
    expect(picture.destroyed).toBe(true);
  });

  it('is reported once when the assets do not have it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { countDraws } = openRenderer();
    const missing = 'content/main/assets/images/gone.png';
    countDraws(missing);
    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    countDraws(missing);
    await Promise.resolve();
    expect(error.mock.calls[0]![0]).toContain(missing);
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('is not looked for under a name that only the code can register', () => {
    const { readPak, countDraws } = openRenderer();
    countDraws('ui_note_window');
    expect(readPak).not.toHaveBeenCalled();
  });
});

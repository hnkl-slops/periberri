import { AssetKind, buildPak, hashAssetId } from '@periberri/asset';
import { MemoryAssetStorage } from '@periberri/hal';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadFontFiles, type FontFile } from './fontFiles.ts';

const HAND: FontFile = { path: 'content/main/assets/fonts/hand.ttf', family: 'Hand', weight: '400', style: 'normal' };
const pak = buildPak([{ id: hashAssetId(HAND.path), kind: AssetKind.Font, data: new Uint8Array([1, 2, 3]) }]);

describe('loadFontFiles', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('gives the browser every font of the packed assets, and goes on after one it cannot load', async () => {
    const added: unknown[] = [];
    vi.stubGlobal('fonts', { add: (face: unknown) => added.push(face) });
    vi.stubGlobal(
      'FontFace',
      class {
        constructor(
          readonly family: string,
          readonly bytes: ArrayBuffer,
          readonly descriptors: object,
        ) {}
        load = () => Promise.resolve(this);
      },
    );
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const storage = new MemoryAssetStorage();
    storage.registerPak('boot.pak', pak);
    await loadFontFiles([{ ...HAND, path: 'content/main/assets/fonts/gone.ttf' }, HAND], storage);
    expect(added).toMatchObject([{ family: 'Hand', descriptors: { weight: '400', style: 'normal' } }]);
    expect(error).toHaveBeenCalledOnce();
  });

  it('lets the game start without its fonts when the assets cannot be read', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    await loadFontFiles([HAND], new MemoryAssetStorage());
    expect(error).toHaveBeenCalledOnce();
  });
});

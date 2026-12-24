/** Fonts that are among the packed assets of a game, so that its text looks alike on every machine. */

import { AssetManager } from '@periberri/asset';
import type { AssetStorage } from '@periberri/hal';
import { getFontFaceSet } from './fontLoading.ts';
import { addNativeFont } from './native.ts';

export interface FontFile {
  /** From the root of the project, such as `content/main/assets/fonts/hand.ttf`. */
  readonly path: string;
  /** The name that `fontFamily` gives. */
  readonly family: string;
  /** As in the `font-weight` of CSS, where a variable font has two. */
  readonly weight: string;
  readonly style: 'normal' | 'italic';
}

const PAK_NAME = 'boot.pak';

async function addWebFont({ family, weight, style }: FontFile, bytes: Uint8Array): Promise<void> {
  const face = new FontFace(family, bytes.slice().buffer, { weight, style });
  await face.load();
  getFontFaceSet()?.add(face);
}

/**
 * Makes the fonts usable by their family. The runner calls it before the game starts, so that no text is drawn in
 * another font first. A font that cannot be loaded is reported, and its text falls back to the next one.
 */
export async function loadFontFiles(files: readonly FontFile[], storage: AssetStorage): Promise<void> {
  const assets = new AssetManager();
  try {
    assets.mountPak(PAK_NAME, await storage.readPak(PAK_NAME));
  } catch (err) {
    console.error('The fonts of the game could not be loaded.', err);
    return;
  }
  for (const file of files) {
    try {
      const bytes = assets.getSlice(file.path);
      if (!bytes) throw new Error('It is not among the assets of the game.');
      if (!addNativeFont(bytes)) await addWebFont(file, bytes);
    } catch (err) {
      console.error(`The font ${file.path} could not be loaded.`, err);
    }
  }
}

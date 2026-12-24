/**
 * Pictures that the GUI names by their path from the root of the project, such as
 * `content/main/assets/images/frame.png`. They come from the packed assets, without any code in the game.
 */

import { AssetManager, decodePng, type DecodedImage } from '@periberri/asset';
import { getAssetStorage } from '@periberri/core';

/** The endings of the picture files that `loadImageFile` reads. */
export const IMAGE_FILE_FORMATS: readonly string[] = ['.png'];

const PAK_NAME = 'boot.pak';

let opening: Promise<AssetManager> | null = null;

/** Opens the packed assets. Pictures asked for meanwhile share them, and they are let go of afterwards. */
function openAssets(): Promise<AssetManager> {
  if (opening) return opening;
  const storage = getAssetStorage();
  if (!storage) return Promise.reject(new Error('No game is running to read assets from.'));
  const opened = storage.readPak(PAK_NAME).then((bytes) => {
    const assets = new AssetManager();
    assets.mountPak(PAK_NAME, bytes);
    return assets;
  });
  const close = () => {
    opening = null;
  };
  opened.then(close, close);
  opening = opened;
  return opened;
}

/** Whether `name` is the path of a picture file rather than a name that the code of the game registers. */
export function isImageFile(name: string): boolean {
  return /^content\/[^/]+\/assets\//.test(name) && IMAGE_FILE_FORMATS.some((format) => name.toLowerCase().endsWith(format));
}

export async function loadImageFile(path: string): Promise<DecodedImage> {
  const bytes = (await openAssets()).getSlice(path);
  if (!bytes) throw new Error(`${path} is not among the assets of the game.`);
  return decodePng(bytes);
}

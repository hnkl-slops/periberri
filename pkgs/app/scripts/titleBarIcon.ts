/** The icon that the title bar of a native game shows, small enough to be a part of its code. */

import fs from 'node:fs';
import path from 'node:path';
import { decodePng, type DecodedImage } from '../../asset/src/png.ts';

/** In pixels. The title bar shows it at 16 layout units. */
const MAX_SIZE = 48;

/** Averages the pixels of `image` that fall on each pixel of a picture of at most `MAX_SIZE` a side. */
export function shrinkImage({ width, height, data }: DecodedImage): DecodedImage {
  const scale = Math.max(1, Math.max(width, height) / MAX_SIZE);
  const toWidth = Math.max(1, Math.round(width / scale));
  const toHeight = Math.max(1, Math.round(height / scale));
  const small = new Uint8Array(toWidth * toHeight * 4);
  for (let y = 0; y < toHeight; y++) {
    const top = Math.round((y * height) / toHeight);
    const bottom = Math.round(((y + 1) * height) / toHeight);
    for (let x = 0; x < toWidth; x++) {
      const left = Math.round((x * width) / toWidth);
      const right = Math.round(((x + 1) * width) / toWidth);
      let [red, green, blue, opacity] = [0, 0, 0, 0];
      for (let fromY = top; fromY < bottom; fromY++) {
        for (let fromX = left; fromX < right; fromX++) {
          const at = (fromY * width + fromX) * 4;
          const alpha = data[at + 3]!;
          red += data[at]! * alpha;
          green += data[at + 1]! * alpha;
          blue += data[at + 2]! * alpha;
          opacity += alpha;
        }
      }
      const to = (y * toWidth + x) * 4;
      if (opacity > 0) small.set([red, green, blue].map((sum) => Math.round(sum / opacity)), to);
      small[to + 3] = Math.round(opacity / ((right - left) * (bottom - top)));
    }
  }
  return { width: toWidth, height: toHeight, data: small };
}

/** Source of the `icon` that `createGameTitleBar` takes, from the PNG that `bundle.icon` names. `null` without one. */
export function titleBarIconSource(projectDir: string, icon: string | undefined): string {
  if (!icon?.toLowerCase().endsWith('.png')) return 'null';
  const file = path.resolve(projectDir, icon);
  if (!fs.existsSync(file)) return 'null';
  const { width, height, data } = shrinkImage(decodePng(fs.readFileSync(file)));
  const encoded = JSON.stringify(Buffer.from(data).toString('base64'));
  return `{ width: ${width}, height: ${height}, data: Uint8Array.from(atob(${encoded}), (c) => c.charCodeAt(0)) }`;
}

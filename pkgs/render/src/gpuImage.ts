/**
 * A picture held in a GPU texture with straight alpha, whose first row is the top of the picture.
 *
 * It is what `@periberri/gui`'s `GpuGuiRenderer` draws for `GuiPainter.drawImage`, registers for sprites
 * with `registerTexture`, and blurs with `setBackdrop`. The same fields make a `Texture3D` from it as
 * `{ kind: 'gpu', ...image }`, which keeps the texture of that moment.
 */

import type { DecodedImage } from '@periberri/asset';
import { GpuTextureUsage, type GpuDevice, type GpuTextureHandle } from '@periberri/hal';

export interface GpuImage {
  readonly texture: GpuTextureHandle;
  /** In pixels. */
  readonly width: number;
  readonly height: number;
}

export function isGpuImage(value: unknown): value is GpuImage {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as GpuImage).texture === 'number' &&
    typeof (value as GpuImage).width === 'number' &&
    typeof (value as GpuImage).height === 'number'
  );
}

/**
 * A copy of straight-alpha RGBA pixels whose transparent pixels take the colour of their visible
 * neighbours, weighted by alpha. Linear filtering mixes in the colour of transparent pixels, and
 * black there would darken the edges of the picture.
 */
function bleedIntoTransparent(data: Uint8Array, width: number, height: number): Uint8Array {
  const out = data.slice();
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * 4;
      if (data[o + 3] !== 0) continue;
      let r = 0;
      let g = 0;
      let b = 0;
      let weight = 0;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny++) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx++) {
          const n = (ny * width + nx) * 4;
          const alpha = data[n + 3]!;
          r += data[n]! * alpha;
          g += data[n + 1]! * alpha;
          b += data[n + 2]! * alpha;
          weight += alpha;
        }
      }
      if (weight === 0) continue;
      out[o] = Math.round(r / weight);
      out[o + 1] = Math.round(g / weight);
      out[o + 2] = Math.round(b / weight);
    }
  }
  return out;
}

/**
 * Uploads decoded pixels, such as `decodePng` of a PNG read from a `.pak`, to a new texture.
 * Transparent pixels take the colour of their neighbours, so the edges stay clean when it is
 * scaled. The caller owns the texture and destroys it with `gpu.destroyTexture(image.texture)`.
 */
export function createGpuImage(gpu: GpuDevice, image: DecodedImage, label = 'gpu-image'): GpuImage {
  const texture = gpu.createTexture({
    label,
    width: image.width,
    height: image.height,
    format: 'rgba8unorm',
    usage: GpuTextureUsage.TEXTURE_BINDING | GpuTextureUsage.COPY_DST,
  });
  gpu.writeTexture(texture, bleedIntoTransparent(image.data, image.width, image.height), image.width, image.height);
  return { texture, width: image.width, height: image.height };
}

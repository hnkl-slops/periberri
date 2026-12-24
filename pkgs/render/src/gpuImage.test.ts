import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { AssetKind, AssetManager, buildPak, decodePng } from '@periberri/asset';
import { HeadlessGpuDevice } from '@periberri/hal';
import { createGpuImage, isGpuImage } from './gpuImage.ts';
import { Texture3D } from './scene3d.ts';

/** A 3x1 PNG: opaque red, transparent black and half-transparent blue. */
function tinyPng(): Uint8Array {
  const u32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const chunk = (type: string, content: ArrayLike<number>) => [
    ...u32(content.length),
    ...[...type].map((c) => c.charCodeAt(0)),
    ...Array.from(content),
    0,
    0,
    0,
    0,
  ];
  return new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    ...chunk('IHDR', [...u32(3), ...u32(1), 8, 6, 0, 0, 0]),
    ...chunk('IDAT', deflateSync(new Uint8Array([0, 255, 0, 0, 255, 0, 0, 0, 0, 0, 0, 255, 128]))),
    ...chunk('IEND', []),
  ]);
}

describe('createGpuImage', () => {
  it('uploads a PNG from a .pak, with its transparent pixels in the colour of their neighbours', () => {
    const assets = new AssetManager();
    assets.mountPak('boot', buildPak([{ logicalPath: 'ui/icon.png', kind: AssetKind.Texture, data: tinyPng() }]));
    const gpu = new HeadlessGpuDevice(100, 100);
    const decoded = decodePng(assets.getSlice('ui/icon.png')!);
    const image = createGpuImage(gpu, decoded);

    expect(image).toMatchObject({ width: 3, height: 1 });
    expect(isGpuImage(image)).toBe(true);
    // Red weighs 255 and blue 128 in the middle pixel, which stays transparent.
    expect([...gpu.textures.get(image.texture)!.data]).toEqual([255, 0, 0, 255, 170, 0, 85, 0, 0, 0, 255, 128]);
    expect([...decoded.data.subarray(4, 8)]).toEqual([0, 0, 0, 0]);
    expect(new Texture3D({ kind: 'gpu', ...image }).width).toBe(3);
  });
});

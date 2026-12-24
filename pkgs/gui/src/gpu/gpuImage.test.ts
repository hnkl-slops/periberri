import { describe, expect, it } from 'vitest';
import { HeadlessGpuDevice } from '@periberri/hal';
import { createGpuImage } from '@periberri/render';
import type { GuiDrawCommand } from '../types.ts';
import { GpuGuiRenderer } from './gpuGuiRenderer.ts';

const noText = { measure: () => 0, rasterize: () => null };

describe('a GpuImage in the GUI', () => {
  it('is drawn by sprites and drawImage, and stays the caller’s when the renderer goes', () => {
    const gpu = new HeadlessGpuDevice(100, 100);
    const image = createGpuImage(gpu, { width: 2, height: 1, data: new Uint8Array([255, 0, 0, 255, 0, 0, 255, 128]) });
    const renderer = new GpuGuiRenderer(gpu, { textRasterizer: noText });
    renderer.registerTexture('icon', image);
    const commands: GuiDrawCommand[] = [
      { kind: 'sprite', x: 0, y: 0, width: 20, height: 10, texture: 'icon', tint: [1, 1, 1, 1], opacity: 1, zIndex: 0 },
      {
        kind: 'surface',
        x: 0,
        y: 20,
        width: 20,
        height: 10,
        borderRadius: 0,
        onPaint: (ctx) => ctx.drawImage(image, 0, 0, 20, 10),
        opacity: 1,
        zIndex: 0,
      },
    ];
    renderer.submitGuiCommands(commands, 100, 100);
    renderer.render();
    const boundTextures = [...gpu.bindGroups.values()].flatMap((group) =>
      group.entries.flatMap((entry) => (entry.resource.type === 'texture' ? [entry.resource.texture] : [])),
    );
    // Once as the sprite's registered texture and once bound for drawImage.
    expect(boundTextures.filter((texture) => texture === image.texture)).toHaveLength(2);
    expect(gpu.submittedCommands.filter((cmd) => cmd.op === 'draw')).toHaveLength(2);

    renderer.destroy();
    expect(gpu.textures.get(image.texture)!.destroyed).toBe(false);
  });
});

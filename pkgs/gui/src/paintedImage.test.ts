import { describe, expect, it } from 'vitest';
import { HeadlessGpuDevice, type RecordedGpuCommand } from '@periberri/hal';
import { Texture3D } from '@periberri/render';
import { PAINT_INSTANCE_FLOATS } from './gpu/lowering.ts';
import { GpuGuiRenderer } from './gpu/gpuGuiRenderer.ts';

const noText = { measure: () => 0, rasterize: () => null };

function setup() {
  const gpu = new HeadlessGpuDevice(200, 100);
  const renderer = new GpuGuiRenderer(gpu, { textRasterizer: noText });
  return { gpu, renderer };
}

/** Labels of the passes and pipelines, and the draws, in the order they were submitted. */
function trace(gpu: HeadlessGpuDevice): string[] {
  return gpu.submittedCommands.flatMap((cmd: RecordedGpuCommand) => {
    if (cmd.op === 'beginRenderPass') return [`pass ${cmd.desc.label}`];
    if (cmd.op === 'setPipeline') return [`pipeline ${gpu.pipelines.get(cmd.pipeline)!.label}`];
    if (cmd.op === 'setScissorRect') return [`scissor ${cmd.x},${cmd.y},${cmd.width},${cmd.height}`];
    if (cmd.op === 'draw') return [`draw ${cmd.vertexCount}x${cmd.instanceCount}`];
    return [];
  });
}

function bufferFloats(gpu: HeadlessGpuDevice, label: string): Float32Array {
  const record = [...gpu.buffers.values()].find((buffer) => buffer.desc.label === label)!;
  return new Float32Array(record.data.buffer, record.data.byteOffset, record.data.byteLength / 4);
}

describe('GpuGuiRenderer.createPaintedImage', () => {
  it('paints into a premultiplied texture and copies it out with straight alpha', () => {
    const { gpu, renderer } = setup();
    const painted = renderer.createPaintedImage(50, 20, 2);
    expect(painted.image).toMatchObject({ width: 100, height: 40 });
    expect(gpu.textures.get(painted.image.texture)!.desc).toMatchObject({ width: 100, height: 40, format: 'rgba8unorm' });

    painted.paint((ctx) => {
      ctx.fillStyle = '#f00';
      ctx.fillRect(0, 0, 50, 20);
    });
    expect(trace(gpu)).toEqual([
      'pass gui-painted',
      'pipeline gui-paint',
      'draw 3x2',
      'pass gui-painted-unpremultiply',
      'pipeline gui-painted-unpremultiply',
      'draw 3x1',
    ]);
    const passes = gpu.submittedCommands.flatMap((cmd) => (cmd.op === 'beginRenderPass' ? [cmd.desc.colorAttachments[0]!] : []));
    expect(passes[0]!.loadOp).toBe('load');
    expect(passes[1]!.texture).toBe(painted.image.texture);
    // The painter works in layout units of the image.
    expect([...bufferFloats(gpu, 'gui-painted-frame')]).toEqual([50, 20, 0, 0, 0, 0, 50, 20]);
  });

  it('clears and clips to a region, leaving the rest as it was', () => {
    const { gpu, renderer } = setup();
    const painted = renderer.createPaintedImage(50, 20, 2);
    painted.paint((ctx) => ctx.fillRect(0, 0, 50, 20), { region: { x: 10, y: 5, width: 20, height: 10 }, clear: true });
    expect(trace(gpu).slice(0, 6)).toEqual([
      'pass gui-painted',
      'scissor 20,10,40,20',
      'pipeline gui-painted-clear',
      'draw 3x1',
      'scissor 0,0,100,40',
      'pipeline gui-paint',
    ]);
    const instances = bufferFloats(gpu, 'gui-painted-instances');
    expect([...instances.subarray(24, PAINT_INSTANCE_FLOATS)]).toEqual([20, 10, 10, 5, 0]);
  });

  it('is drawn by drawImage and sprites, and shown by a Texture3D', () => {
    const { gpu, renderer } = setup();
    const painted = renderer.createPaintedImage(10, 10, 1);
    renderer.registerTexture('tile', painted.image);
    renderer.submitGuiCommands(
      [
        { kind: 'sprite', x: 0, y: 0, width: 10, height: 10, texture: 'tile', tint: [1, 1, 1, 1], opacity: 1, zIndex: 0 },
        {
          kind: 'surface',
          x: 20,
          y: 0,
          width: 10,
          height: 10,
          borderRadius: 0,
          onPaint: (ctx) => ctx.drawImage(painted.image, 0, 0, 10, 10),
          opacity: 1,
          zIndex: 0,
        },
      ],
      200,
      100,
    );
    renderer.render();
    const bound = [...gpu.bindGroups.values()].filter((group) =>
      group.entries.some((entry) => entry.resource.type === 'texture' && entry.resource.texture === painted.image.texture),
    );
    expect(bound).toHaveLength(2);
    expect(new Texture3D({ kind: 'gpu', ...painted.image }).width).toBe(10);
  });

  it('keeps its triangles when its paint paints another image on the way', () => {
    const { gpu, renderer } = setup();
    const outer = renderer.createPaintedImage(10, 10, 1);
    const inner = renderer.createPaintedImage(10, 10, 1);
    outer.paint((ctx) => {
      ctx.fillRect(0, 0, 5, 5);
      inner.paint((innerCtx) => innerCtx.fillRect(0, 0, 10, 10));
      ctx.fillRect(5, 5, 5, 5);
    });
    const draws = trace(gpu).filter((line) => line.startsWith('draw 3x') && line !== 'draw 3x1');
    // The inner paint is submitted first, then both rectangles of the outer one.
    expect(draws).toEqual(['draw 3x2', 'draw 3x4']);
  });

  it('frees both textures on destroy, and refuses to paint afterwards', () => {
    const { gpu, renderer } = setup();
    const painted = renderer.createPaintedImage(10, 10, 1);
    const kept = renderer.createPaintedImage(10, 10, 1);
    const before = new Set(gpu.textures.keys());
    painted.destroy();
    const destroyed = [...before].filter((handle) => gpu.textures.get(handle)!.destroyed);
    expect(destroyed).toHaveLength(2);
    expect(() => painted.paint(() => {})).toThrow(/after destroy/);

    renderer.destroy();
    expect(gpu.textures.get(kept.image.texture)!.destroyed).toBe(true);
  });
});

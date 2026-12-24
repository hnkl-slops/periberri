import { describe, expect, it } from 'vitest';
import { WorldStore } from '@periberri/core';
import { HeadlessGpuDevice, HeadlessWindowSurface, type GpuBindGroupHandle } from '@periberri/hal';
import { Material3D, MeshNode3D, PerspectiveCamera3D, Scene3D, Scene3DRenderer, boxGeometry3D } from '@periberri/render';
import { wrapTextLines } from '../layout.ts';
import type { GuiPainter } from '../painter.ts';
import { GUI_SHADER_MAX_PARAMS, type ColorTuple, type GuiDrawCommand, type GuiShader } from '../types.ts';
import { GpuCanvas } from './gpuCanvas.ts';
import { GpuGuiRenderer } from './gpuGuiRenderer.ts';
import { GuiPanel3D } from './guiPanel3d.ts';
import {
  LoweringScratch,
  SHAPE_INSTANCE_FLOATS,
  TRIANGLE_INSTANCE_FLOATS,
  WHITE_TEXTURE,
  lowerCommands,
  type LoweringResources,
} from './lowering.ts';
import { SHAPE_KIND } from './shaders.ts';
import { triangulatePolygon } from './tessellation.ts';
import type { GuiTextRasterizer } from './textRasterizer.ts';

const RAMP_TEXTURE = 7;
const BACKDROP_TEXTURE = 8;
const IMAGE_TEXTURE = 9;

function fakeResources(overrides: Partial<LoweringResources> = {}): LoweringResources {
  return {
    viewport: { width: 200, height: 100 },
    measureText: (text, font) => text.length * font.size * 0.5,
    wrapText: (text, font, maxWidth) => wrapTextLines(text, maxWidth, (segment) => segment.length * font.size * 0.5),
    textLine: () => null,
    image: () => null,
    gradientRamp: () => RAMP_TEXTURE,
    imageTexture: () => IMAGE_TEXTURE,
    retainTexture: () => {},
    backdrop: () => null,
    ...overrides,
  };
}

function rect(overrides: Partial<Extract<GuiDrawCommand, { kind: 'rect' }>> = {}): GuiDrawCommand {
  return {
    kind: 'rect',
    x: 10,
    y: 20,
    width: 100,
    height: 40,
    color: [1, 0, 0, 1],
    borderRadius: 8,
    opacity: 1,
    zIndex: 0,
    ...overrides,
  };
}

function shapeAt(scratch: LoweringScratch, index: number): Float32Array {
  return scratch.shapes.view.subarray(index * SHAPE_INSTANCE_FLOATS, (index + 1) * SHAPE_INSTANCE_FLOATS);
}

/**
 * Every text is a fully covered bitmap as wide as its character count. A filled line with an emoji
 * comes back as RGBA, as colour glyphs do from a real rasterizer.
 */
function fakeRasterizer(): GuiTextRasterizer & { rasterized: string[] } {
  const rasterized: string[] = [];
  return {
    rasterized,
    measure: (text, font) => text.length * font.size,
    rasterize(text, font, scale, strokeWidth, blur, fill) {
      rasterized.push(text);
      const width = Math.ceil(text.length * font.size * scale);
      const height = Math.ceil(font.size * scale);
      const rgba = fill !== null && /\p{Extended_Pictographic}/u.test(text);
      return {
        format: rgba ? 'rgba' : 'coverage',
        data: new Uint8Array(width * height * (rgba ? 4 : 1)).fill(255),
        width,
        height,
        left: 0,
        top: -font.size * 0.5,
        advance: text.length * font.size,
      };
    },
  };
}

function text(value: string, overrides: Partial<Extract<GuiDrawCommand, { kind: 'text' }>> = {}): GuiDrawCommand {
  return {
    kind: 'text',
    x: 0,
    y: 0,
    width: 200,
    height: 20,
    text: value,
    fontSize: 10,
    lineHeight: 20,
    color: [1, 1, 1, 1],
    align: 'left',
    opacity: 1,
    zIndex: 0,
    ...overrides,
  };
}

describe('triangulatePolygon', () => {
  it('marks only outline edges of a concave polygon for anti-aliasing', () => {
    // An arrowhead: the notch at (2, 1) makes it concave.
    const triangles = triangulatePolygon([
      [0, 0],
      [2, 1],
      [4, 0],
      [2, 4],
    ]);
    expect(triangles).toHaveLength(2);
    const outlineEdges = triangles.reduce(
      (sum, t) => sum + (t.boundaryMask & 1) + ((t.boundaryMask >> 1) & 1) + ((t.boundaryMask >> 2) & 1),
      0,
    );
    expect(outlineEdges).toBe(4);
    const area = triangles.reduce(
      (sum, t) =>
        sum + Math.abs((t.p1[0] - t.p0[0]) * (t.p2[1] - t.p0[1]) - (t.p1[1] - t.p0[1]) * (t.p2[0] - t.p0[0])) / 2,
      0,
    );
    expect(area).toBeCloseTo(6);
  });
});

describe('lowerCommands', () => {
  it('turns the pieces of a text around their middle, with the outlines under all the fills', () => {
    const scratch = new LoweringScratch();
    const textLine: LoweringResources['textLine'] = (value) => ({
      format: 'coverage', texture: 3, left: 0, top: -5, width: value.length * 10, height: 10, advance: value.length * 10,
    });
    const pieces = [
      { text: 'ab', x: 0, y: 10, centerX: 0, offsetX: 0, offsetY: 0, angle: 0 },
      { text: 'c', x: 20, y: 10, centerX: 25, offsetX: 3, offsetY: 4, angle: Math.PI / 2 },
    ];
    lowerCommands([text('abc', { x: 100, y: 50, pieces, textStroke: { color: [0, 0, 1, 1], width: 2 } })], fakeResources({ textLine }), 1, scratch);
    expect(scratch.shapes.instanceCount).toBe(4);
    expect([0, 1, 2, 3].map((i) => shapeAt(scratch, i)[24])).toEqual([0, 0, 1, 1]);
    const middleOf = (i: number) => {
      const [a, b, c, d, tx, ty, cx, cy] = shapeAt(scratch, i) as unknown as number[];
      return [a! * cx! + c! * cy! + tx!, b! * cx! + d! * cy! + ty!];
    };
    expect(middleOf(2)).toEqual([110, 60]);
    expect(middleOf(3)[0]).toBeCloseTo(128);
    expect(middleOf(3)[1]).toBeCloseTo(64);
    expect(shapeAt(scratch, 3)[1]).toBeCloseTo(1);
  });

  it('lowers a styled rect to shadow, fill, gradient and border in paint order', () => {
    const scratch = new LoweringScratch();
    const runs = lowerCommands(
      [
        rect({
          boxShadow: { color: [0, 0, 0, 0.5], blur: 6, offsetX: 0, offsetY: 4 },
          backgroundGradient: {
            kind: 'linear',
            angleDeg: 90,
            stops: [
              { offset: 0, color: [1, 1, 1, 1] },
              { offset: 1, color: [0, 0, 0, 1] },
            ],
          },
          borderColor: [0, 0, 1, 1],
          borderWidth: 2,
        }),
      ],
      fakeResources(),
      1,
      scratch,
    );

    expect(runs).toEqual([
      { kind: 'shape', texture: WHITE_TEXTURE, firstInstance: 0, instanceCount: 2 },
      { kind: 'shape', texture: RAMP_TEXTURE, firstInstance: 2, instanceCount: 1 },
      { kind: 'shape', texture: WHITE_TEXTURE, firstInstance: 3, instanceCount: 1 },
    ]);

    const shadow = shapeAt(scratch, 0);
    expect([shadow[6], shadow[7]]).toEqual([60, 44]);
    expect(shadow[13]).toBe(6);

    const fill = shapeAt(scratch, 1);
    expect(Array.from(fill.subarray(6, 10))).toEqual([60, 40, 50, 20]);
    expect(fill[11]).toBe(8);

    const gradient = shapeAt(scratch, 2);
    expect(gradient[14]).toBe(SHAPE_KIND.gradient);
    // 90 degrees runs left to right, across the full width.
    expect(gradient[16]).toBeCloseTo(1);
    expect(gradient[17]).toBeCloseTo(0);
    expect(gradient[18]).toBeCloseTo(1 / 100);

    expect(shapeAt(scratch, 3)[12]).toBe(2);
  });

  it('draws the backdrop under a rect only when a backdrop is known', () => {
    const command = rect({ backdropFilter: { saturate: 0, contrast: 1.5 } });
    const without = new LoweringScratch();
    lowerCommands([command], fakeResources(), 1, without);
    expect(without.shapes.instanceCount).toBe(1);

    const scratch = new LoweringScratch();
    const runs = lowerCommands([command], fakeResources({ backdrop: () => BACKDROP_TEXTURE }), 1, scratch);
    expect(runs.map((run) => (run.kind === 'shader' ? null : run.texture))).toEqual([BACKDROP_TEXTURE, WHITE_TEXTURE]);
    const backdrop = shapeAt(scratch, 0);
    expect(backdrop[14]).toBe(SHAPE_KIND.backdrop);
    expect(backdrop[16]).toBe(0);
    expect(backdrop[17]).toBe(1.5);
  });

  it('carries nested transforms and clips, and restores them on pop', () => {
    const scratch = new LoweringScratch();
    lowerCommands(
      [
        {
          kind: 'transformPush',
          x: 0,
          y: 0,
          width: 100,
          height: 100,
          translateX: 30,
          translateY: 0,
          scaleX: 2,
          scaleY: 2,
          rotation: 0,
          transformOrigin: [0, 0],
          zIndex: 0,
        },
        { kind: 'clipPush', x: 0, y: 0, width: 50, height: 50, borderRadius: 5, zIndex: 0 },
        rect(),
        { kind: 'clipPop', zIndex: 0 },
        { kind: 'transformPop', zIndex: 0 },
        rect(),
      ],
      fakeResources(),
      1,
      scratch,
    );

    const inside = shapeAt(scratch, 0);
    expect(Array.from(inside.subarray(0, 6))).toEqual([2, 0, 0, 2, 30, 0]);
    // The clip box (0,0)-(50,50) lands at (30,0)-(130,100) in the viewport.
    expect(Array.from(inside.subarray(28, 33))).toEqual([80, 50, 50, 50, 10]);

    const outside = shapeAt(scratch, 1);
    expect(Array.from(outside.subarray(0, 6))).toEqual([1, 0, 0, 1, 0, 0]);
    expect(outside[30]).toBeGreaterThan(1e8);
  });

  it('lowers vector shapes to oriented boxes, an arc and fill triangles', () => {
    const scratch = new LoweringScratch();
    const runs = lowerCommands(
      [
        {
          kind: 'vector',
          x: 100,
          y: 100,
          width: 50,
          height: 50,
          opacity: 1,
          zIndex: 0,
          shapes: [
            { kind: 'line', x1: 0, y1: 0, x2: 0, y2: 10, strokeColor: '#ffffff', strokeWidth: 4, lineCap: 'round' },
            { kind: 'arc', cx: 0, cy: 0, radius: 20, startAngle: 0, endAngle: Math.PI, strokeColor: '#ffffff', strokeWidth: 6 },
            { kind: 'polygon', points: [[0, 0], [10, 0], [10, 10], [0, 10]], fillColor: '#ff0000' },
          ],
        },
      ],
      fakeResources(),
      1,
      scratch,
    );
    expect(runs.map((run) => [run.kind, run.instanceCount])).toEqual([
      ['shape', 2],
      ['triangle', 2],
    ]);

    const line = shapeAt(scratch, 0);
    // A vertical line turns the box a quarter turn around its midpoint (100, 105).
    expect(line[0]).toBeCloseTo(0);
    expect(line[1]).toBeCloseTo(1);
    expect([line[4], line[5]]).toEqual([100, 105]);
    expect([line[8], line[9], line[11]]).toEqual([7, 2, 2]);

    const arc = shapeAt(scratch, 1);
    expect(arc[14]).toBe(SHAPE_KIND.arc);
    expect(arc[16]).toBeCloseTo(Math.PI / 2);
    expect(arc[17]).toBeCloseTo(Math.PI / 2);

    expect(scratch.triangles.view).toHaveLength(2 * TRIANGLE_INSTANCE_FLOATS);
    expect(Array.from(scratch.triangles.view.subarray(6, 10))).toEqual([1, 0, 0, 1]);
  });

  it('wraps text, aligns each line by its advance and draws shadow, stroke and fill', () => {
    const requests: [string, number, number][] = [];
    const scratch = new LoweringScratch();
    lowerCommands(
      [
        text('aaaa bbbb', {
          width: 30,
          align: 'right',
          textStroke: { color: [0, 0, 0, 1], width: 2 },
          textShadow: { color: [0, 0, 0, 0.5], blur: 3, offsetX: 1, offsetY: 2 },
        }),
      ],
      fakeResources({
        textLine(line, font, scale, strokeWidth, blur) {
          requests.push([line, strokeWidth, blur]);
          return { format: 'coverage', texture: 3, left: 0, top: -5, width: 20, height: 10, advance: 20 };
        },
      }),
      2,
      scratch,
    );

    expect(requests).toEqual([
      ['aaaa', 2, 3],
      ['aaaa', 2, 0],
      ['aaaa', 0, 0],
      ['bbbb', 2, 3],
      ['bbbb', 2, 0],
      ['bbbb', 0, 0],
    ]);
    const shadow = shapeAt(scratch, 0);
    expect([shadow[6], shadow[7]]).toEqual([21, 12]);
    const secondLineFill = shapeAt(scratch, 5);
    expect(secondLineFill[14]).toBe(SHAPE_KIND.glyph);
    expect([secondLineFill[6], secondLineFill[7]]).toEqual([20, 30]);
  });

  it('draws an RGBA fill untinted, and its shadow as one colour even without blur', () => {
    const fills: (ColorTuple | null)[] = [];
    const scratch = new LoweringScratch();
    lowerCommands(
      [
        text('🔫 bang', {
          color: [1, 0.5, 0, 0.5],
          textShadow: { color: [0, 0, 0, 1], blur: 0, offsetX: 1, offsetY: 1 },
          textStroke: { color: [1, 0, 0, 1], width: 2 },
        }),
      ],
      fakeResources({
        textLine(line, font, scale, strokeWidth, blur, fill) {
          fills.push(fill);
          const format = fill === null ? 'coverage' : 'rgba';
          return { format, texture: 3, left: 0, top: -5, width: 20, height: 10, advance: 20 };
        },
      }),
      1,
      scratch,
    );

    expect(fills).toEqual([null, null, [1, 0.5, 0, 0.5]]);
    const shadow = shapeAt(scratch, 0);
    expect(shadow[14]).toBe(SHAPE_KIND.glyph);
    expect(Array.from(shadow.subarray(24, 28))).toEqual([0, 0, 0, 1]);
    const fill = shapeAt(scratch, 2);
    expect(fill[14]).toBe(SHAPE_KIND.image);
    expect(Array.from(fill.subarray(24, 28))).toEqual([1, 1, 1, 0.5]);
  });
});

const SHADE_WHITE = 'fn shade(input: GuiShaderInput) -> vec4f { return vec4f(1.0); }';
const SHADE_PARAM = 'fn shade(input: GuiShaderInput) -> vec4f { return guiParams[0]; }';

function shaderBox(
  shader: GuiShader,
  overrides: Partial<Extract<GuiDrawCommand, { kind: 'shader' }>> = {},
): GuiDrawCommand {
  return {
    kind: 'shader',
    x: 10,
    y: 20,
    width: 100,
    height: 40,
    borderRadius: 6,
    shader,
    opacity: 1,
    zIndex: 0,
    ...overrides,
  };
}

describe('lowering a shader box', () => {
  it('writes one shape instance with the rounded box, opacity, clip and pixel ratio, in a run of its own', () => {
    const shader = { code: SHADE_WHITE };
    const scratch = new LoweringScratch();
    const runs = lowerCommands(
      [
        {
          kind: 'transformPush',
          x: 0,
          y: 0,
          width: 0,
          height: 0,
          translateX: 0,
          translateY: 0,
          scaleX: 2,
          scaleY: 2,
          rotation: 0,
          transformOrigin: [0, 0],
          zIndex: 0,
        },
        { kind: 'clipPush', x: 0, y: 0, width: 50, height: 50, zIndex: 0 },
        shaderBox(shader, { opacity: 0.25 }),
        shaderBox(shader),
        { kind: 'clipPop', zIndex: 0 },
        { kind: 'transformPop', zIndex: 0 },
      ],
      fakeResources(),
      1.5,
      scratch,
    );

    expect(runs).toEqual([
      { kind: 'shader', shader, backdrop: null, content: null, shaderIndex: 0, firstInstance: 0, instanceCount: 1 },
      { kind: 'shader', shader, backdrop: null, content: null, shaderIndex: 1, firstInstance: 1, instanceCount: 1 },
    ]);
    const box = shapeAt(scratch, 0);
    expect(Array.from(box.subarray(0, 6))).toEqual([2, 0, 0, 2, 0, 0]);
    // The quad reaches a layout unit past the box, so its edge can be smoothed.
    expect(Array.from(box.subarray(6, 12))).toEqual([60, 40, 50, 20, 1, 6]);
    expect(box[14]).toBe(SHAPE_KIND.shader);
    expect(box[16]).toBe(3);
    expect(box[27]).toBe(0.25);
    expect(Array.from(box.subarray(28, 33))).toEqual([50, 50, 50, 50, 0]);
  });
});

describe('lowering a filter', () => {
  const filterBox = (overrides: Partial<Extract<GuiDrawCommand, { kind: 'filter' }>> = {}): GuiDrawCommand => ({
    kind: 'filter',
    x: 10,
    y: 20,
    width: 100,
    height: 40,
    filter: { code: SHADE_WHITE, bleed: 4 },
    content: [rect()],
    opacity: 1,
    zIndex: 0,
    ...overrides,
  });

  it('keeps the content apart in a layer around the box, and cuts only the result by the clip', () => {
    const scratch = new LoweringScratch();
    const runs = lowerCommands(
      [
        rect(),
        { kind: 'clipPush', x: 0, y: 0, width: 50, height: 50, zIndex: 0 },
        filterBox({ opacity: 0.5 }),
        { kind: 'clipPop', zIndex: 0 },
        rect(),
      ],
      fakeResources({ backdrop: () => BACKDROP_TEXTURE }),
      2,
      scratch,
    );

    expect(runs.map((run) => [run.kind, run.firstInstance])).toEqual([
      ['shape', 0],
      ['shader', 2],
      ['shape', 3],
    ]);
    const run = runs[1]!;
    if (run.kind !== 'shader') throw new Error('Expected the filter to be a shader run');
    expect(run.backdrop).toBe(BACKDROP_TEXTURE);
    // The box with 4 + 1 units around it is 220 x 100 pixels, and layers grow in steps of 64.
    expect(run.content).toEqual({
      x: 10,
      y: 30,
      width: 256,
      height: 128,
      runs: [{ kind: 'shape', texture: WHITE_TEXTURE, firstInstance: 1, instanceCount: 1 }],
    });
    expect(shapeAt(scratch, 1)[30]).toBe(1e9);

    const result = shapeAt(scratch, 2);
    expect(Array.from(result.subarray(16, 20))).toEqual([2, 1, 1, 5]);
    expect(Array.from(result.subarray(24, 28))).toEqual([5, 15, 2, 0.5]);
    expect(Array.from(result.subarray(28, 33))).toEqual([25, 25, 25, 25, 0]);
  });

  it('leaves out a filter that is outside of the viewport or of the clip', () => {
    const scratch = new LoweringScratch();
    const runs = lowerCommands(
      [
        filterBox({ x: 300 }),
        { kind: 'clipPush', x: 0, y: 0, width: 5, height: 5, zIndex: 0 },
        filterBox(),
        { kind: 'clipPop', zIndex: 0 },
      ],
      fakeResources(),
      1,
      scratch,
    );
    expect(runs).toEqual([]);
    expect(scratch.shapes.instanceCount).toBe(0);
  });
});

describe('GpuGuiRenderer', () => {
  it('builds one pipeline per shader code and keeps it across frames', () => {
    const gpu = new HeadlessGpuDevice(200, 100);
    const renderer = new GpuGuiRenderer(gpu);
    const shaderPipelines = (): number => [...gpu.pipelines.values()].filter((p) => p.label === 'gui-shader').length;

    for (let frame = 0; frame < 3; frame++) {
      renderer.submitGuiCommands([shaderBox({ code: SHADE_WHITE }), shaderBox({ code: SHADE_WHITE })], 200, 100);
      renderer.render();
    }
    expect(shaderPipelines()).toBe(1);

    renderer.submitGuiCommands([shaderBox({ code: SHADE_PARAM })], 200, 100);
    renderer.render();
    expect(shaderPipelines()).toBe(2);
    const pipeline = [...gpu.pipelines.values()].find((p) => p.label === 'gui-shader')!;
    expect(gpu.shaders.get(pipeline.shader)?.code).toContain(SHADE_WHITE);
  });

  it('draws shader boxes in paint order, each with its own block of params', () => {
    const gpu = new HeadlessGpuDevice(200, 100);
    const renderer = new GpuGuiRenderer(gpu);
    const first = new Float32Array([1, 0, 0, 1]);
    const second = new Float32Array([0, 0, 1, 1]);
    renderer.submitGuiCommands(
      [rect(), shaderBox({ code: SHADE_PARAM, params: first }), rect(), shaderBox({ code: SHADE_PARAM, params: second })],
      200,
      100,
    );
    renderer.render();

    const pass = gpu.submittedCommands.filter((c) => c.op === 'setPipeline' || c.op === 'draw' || c.op === 'setBindGroup');
    const shaderPipeline = [...gpu.pipelines.entries()].find(([, p]) => p.label === 'gui-shader')![0];
    const pipelines = pass.filter((c) => c.op === 'setPipeline').map((c) => c.pipeline === shaderPipeline);
    expect(pipelines).toEqual([false, true, false, true]);
    const offsets = pass.filter((c) => c.op === 'setBindGroup' && c.dynamicOffsets.length > 0);
    expect(offsets.map((c) => c.op === 'setBindGroup' && c.dynamicOffsets)).toEqual([[0], [2048]]);

    const buffer = [...gpu.buffers.values()].find((b) => b.desc.label === 'gui-shader-params')!;
    const uploaded = (): number[] => Array.from(new Float32Array(buffer.data.buffer, 0, 516)).filter((_, i) => i % 512 < 4);
    expect(uploaded()).toEqual([1, 0, 0, 1, 0, 0, 1, 1]);

    // The game changes the numbers in place, and the renderer reads them again without a new submit.
    first[0] = 0.5;
    renderer.render();
    expect(uploaded()).toEqual([0.5, 0, 0, 1, 0, 0, 1, 1]);
  });

  it('draws the content of nested filters into layers, from the inside, and reuses the textures', () => {
    const gpu = new HeadlessGpuDevice(200, 100, 'bgra8unorm');
    const renderer = new GpuGuiRenderer(gpu);
    const scene = gpu.createTexture({ width: 200, height: 100, format: 'rgba8unorm', usage: 0 });
    renderer.setBackdrop({ texture: scene, width: 200, height: 100 });
    const box = { x: 0, y: 0, width: 50, height: 50, opacity: 1, zIndex: 0 };
    const inner: GuiDrawCommand = {
      ...box,
      kind: 'filter',
      filter: { code: SHADE_PARAM, params: new Float32Array([1, 0, 0, 1]) },
      content: [rect()],
    };
    const outer: GuiDrawCommand = {
      ...box,
      kind: 'filter',
      filter: { code: SHADE_PARAM, params: new Float32Array([0, 1, 0, 1]) },
      content: [inner],
    };
    for (let frame = 0; frame < 3; frame++) {
      renderer.submitGuiCommands([outer], 200, 100);
      renderer.render();
    }

    const layers = [...gpu.textures.entries()].filter(([, t]) => t.desc.label === 'gui-layer');
    expect(layers.map(([, t]) => [t.desc.width, t.desc.height])).toEqual([
      [64, 64],
      [64, 64],
    ]);
    const passes = gpu.submittedCommands.filter((c) => c.op === 'beginRenderPass').slice(-3);
    expect(passes.map((c) => c.desc.label)).toEqual(['gui-layer', 'gui-layer', 'gui']);
    expect(passes.map((c) => c.desc.colorAttachments[0]!.texture)).toEqual([
      layers[0]![0],
      layers[1]![0],
      gpu.getCurrentTexture(),
    ]);

    // Each shader binds its own block of params, and reads the backdrop and the layer drawn for it.
    const bound = (index: number): GpuBindGroupHandle[] =>
      gpu.submittedCommands.flatMap((c) => (c.op === 'setBindGroup' && c.index === index ? [c.bindGroup] : [])).slice(-2);
    const read = (group: GpuBindGroupHandle) => {
      const { resource } = gpu.bindGroups.get(group)!.entries[0]!;
      return resource.type === 'texture' ? resource.texture : null;
    };
    expect(bound(2).map(read)).toEqual([scene, scene]);
    expect(bound(3).map(read)).toEqual([layers[0]![0], layers[1]![0]]);
    const offsets = gpu.submittedCommands.flatMap((c) =>
      c.op === 'setBindGroup' && c.dynamicOffsets.length > 0 ? c.dynamicOffsets : [],
    );
    expect(offsets.slice(-2)).toEqual([0, 2048]);

    for (let frame = 0; frame < 130; frame++) {
      renderer.submitGuiCommands([], 200, 100);
      renderer.render();
    }
    expect(layers.every(([, t]) => t.destroyed)).toBe(true);
  });

  it('refuses more params than the shader can receive', () => {
    const gpu = new HeadlessGpuDevice(200, 100);
    const renderer = new GpuGuiRenderer(gpu);
    renderer.submitGuiCommands([shaderBox({ code: SHADE_PARAM, params: new Float32Array(GUI_SHADER_MAX_PARAMS * 4 + 1) })], 200, 100);
    expect(() => renderer.render()).toThrow(RangeError);
  });

  it('replays the runs in one pass over what the target already holds', () => {
    const gpu = new HeadlessGpuDevice(200, 100);
    const renderer = new GpuGuiRenderer(gpu);
    renderer.submitGuiCommands(
      [
        rect(),
        {
          kind: 'vector',
          x: 0,
          y: 0,
          width: 10,
          height: 10,
          opacity: 1,
          zIndex: 0,
          shapes: [{ kind: 'polygon', points: [[0, 0], [10, 0], [0, 10]], fillColor: '#00ff00' }],
        },
      ],
      200,
      100,
    );
    renderer.render();

    const pass = gpu.submittedCommands.find((command) => command.op === 'beginRenderPass');
    expect(pass?.desc.colorAttachments[0]).toMatchObject({ texture: gpu.getCurrentTexture(), loadOp: 'load' });
    const draws = gpu.submittedCommands.filter((command) => command.op === 'draw');
    expect(draws.map((draw) => [draw.vertexCount, draw.instanceCount])).toEqual([
      [6, 1],
      [3, 1],
    ]);
  });

  it('blurs the backdrop in two passes into a smaller copy before drawing the GUI', () => {
    const gpu = new HeadlessGpuDevice(400, 200);
    const renderer = new GpuGuiRenderer(gpu);
    const scene = gpu.createTexture({ width: 400, height: 200, format: 'rgba8unorm', usage: 0 });
    renderer.setBackdrop({ texture: scene, width: 400, height: 200 });
    // 8 layout units are 16 pixels at this pixel ratio, which a copy at a quarter of the size can hold.
    renderer.submitGuiCommands([rect({ backdropFilter: { blur: 8 } })], 200, 100);
    renderer.render();

    const blurred = [...gpu.textures.values()].filter((t) => t.desc.label === 'gui-backdrop-blur');
    expect(blurred.map((t) => [t.desc.width, t.desc.height])).toEqual([
      [100, 50],
      [100, 50],
    ]);
    const passes = gpu.submittedCommands.filter((command) => command.op === 'beginRenderPass');
    expect(passes.map((pass) => pass.desc.label)).toEqual(['gui-backdrop-blur', 'gui-backdrop-blur', 'gui']);

    for (let frame = 0; frame < 130; frame++) renderer.submitGuiCommands([], 200, 100);
    expect(blurred.every((t) => t.destroyed)).toBe(true);
  });

  it('skips text without a rasterizer', () => {
    const gpu = new HeadlessGpuDevice(200, 100);
    const renderer = new GpuGuiRenderer(gpu);
    renderer.submitGuiCommands([text('hello')], 200, 100);
    renderer.render();
    expect(gpu.submittedCommands.some((command) => command.op === 'draw')).toBe(false);
  });

  it('wraps a text once for each width, and again after it was unused for a while', () => {
    const measured: string[] = [];
    const rasterizer = fakeRasterizer();
    const { measure } = rasterizer;
    rasterizer.measure = (value, font) => {
      measured.push(value);
      return measure(value, font);
    };
    const renderer = new GpuGuiRenderer(new HeadlessGpuDevice(200, 100), { textRasterizer: rasterizer });
    const measuredBy = (...commands: GuiDrawCommand[]): number => {
      measured.length = 0;
      renderer.submitGuiCommands(commands, 200, 100);
      return measured.length;
    };

    const first = measuredBy(text('aaaa bbbb', { width: 50 }));
    expect(first).toBeGreaterThan(0);
    expect(rasterizer.rasterized).toEqual(['aaaa', 'bbbb']);
    expect(measuredBy(text('aaaa bbbb', { width: 50, y: 40 }))).toBe(0);
    expect(measuredBy(text('aaaa bbbb', { width: 200 }))).toBeGreaterThan(0);
    expect(rasterizer.rasterized).toEqual(['aaaa', 'bbbb', 'aaaa bbbb']);

    for (let frame = 0; frame < 130; frame++) measuredBy();
    expect(measuredBy(text('aaaa bbbb', { width: 50 }))).toBe(first);
  });

  it('rasterizes a line of text once, at the pixel ratio of the target, and drops it when unused', () => {
    const gpu = new HeadlessGpuDevice(400, 200);
    const rasterizer = fakeRasterizer();
    const renderer = new GpuGuiRenderer(gpu, { textRasterizer: rasterizer });
    const liveTextures = (): number => [...gpu.textures.values()].filter((t) => !t.destroyed && t.desc.label === 'gui-text').length;

    renderer.submitGuiCommands([text('hello')], 200, 100);
    renderer.submitGuiCommands([text('hello')], 200, 100);
    expect(rasterizer.rasterized).toEqual(['hello']);
    const texture = [...gpu.textures.values()].find((t) => t.desc.label === 'gui-text');
    expect(texture?.desc).toMatchObject({ width: 100, height: 20, format: 'r8unorm' });
    expect(liveTextures()).toBe(1);

    for (let frame = 0; frame < 130; frame++) renderer.submitGuiCommands([], 200, 100);
    expect(liveTextures()).toBe(0);
  });

  it('keeps an RGBA line per fill colour, and a coverage line for every colour', () => {
    const gpu = new HeadlessGpuDevice(400, 200);
    const rasterizer = fakeRasterizer();
    const renderer = new GpuGuiRenderer(gpu, { textRasterizer: rasterizer });
    const textTextures = () => [...gpu.textures.values()].filter((t) => t.desc.label === 'gui-text');

    renderer.submitGuiCommands([text('plain', { color: [1, 0, 0, 1] }), text('🔫', { color: [1, 0, 0, 1] })], 200, 100);
    renderer.submitGuiCommands([text('plain', { color: [0, 0, 1, 1] }), text('🔫', { color: [0, 0, 1, 1] })], 200, 100);
    renderer.submitGuiCommands([text('🔫', { color: [1, 0, 0, 0.5] })], 200, 100);
    expect(rasterizer.rasterized).toEqual(['plain', '🔫', '🔫']);
    expect(textTextures().map((t) => t.desc.format)).toEqual(['r8unorm', 'rgba8unorm', 'rgba8unorm']);

    for (let frame = 0; frame < 130; frame++) renderer.submitGuiCommands([], 200, 100);
    expect(textTextures().every((t) => t.destroyed)).toBe(true);
  });

  it('keeps the shadow of a line apart from its fill, even when neither is blurred', () => {
    const gpu = new HeadlessGpuDevice(400, 200);
    const renderer = new GpuGuiRenderer(gpu, { textRasterizer: fakeRasterizer() });
    renderer.submitGuiCommands(
      [text('🔫', { textShadow: { color: [0, 0, 0, 1], blur: 0, offsetX: 1, offsetY: 1 } })],
      200,
      100,
    );
    const textures = [...gpu.textures.values()].filter((t) => t.desc.label === 'gui-text');
    expect(textures.map((t) => t.desc.format)).toEqual(['r8unorm', 'rgba8unorm']);
  });

  it('frees every line of a key whose colour glyphs only show in some fill colours', () => {
    const gpu = new HeadlessGpuDevice(400, 200);
    const fake = fakeRasterizer();
    // An emoji drawn in a colour of its own blends into a matching fill, as in the browser.
    const renderer = new GpuGuiRenderer(gpu, {
      textRasterizer: {
        ...fake,
        rasterize: (line, font, scale, strokeWidth, blur, fill) => {
          const bitmap = fake.rasterize(line, font, scale, strokeWidth, blur, fill);
          return bitmap && fill?.[0] === 0 ? { ...bitmap, format: 'coverage', data: bitmap.data.subarray(0, bitmap.width * bitmap.height) } : bitmap;
        },
      },
    });
    const textTextures = () => [...gpu.textures.values()].filter((t) => t.desc.label === 'gui-text');

    renderer.submitGuiCommands([text('🔫', { color: [1, 0, 0, 1] })], 200, 100);
    renderer.submitGuiCommands([text('🔫', { color: [0, 0, 1, 1] })], 200, 100);
    renderer.submitGuiCommands([text('🔫', { color: [1, 0, 0, 1] }), text('🔫', { color: [0, 0, 1, 1] })], 200, 100);
    expect(fake.rasterized).toEqual(['🔫', '🔫']);

    for (let frame = 0; frame < 130; frame++) renderer.submitGuiCommands([], 200, 100);
    expect(textTextures().map((t) => t.destroyed)).toEqual([true, true]);
  });

  it('draws registered textures for sprites and leaves them alive when destroyed', () => {
    const gpu = new HeadlessGpuDevice(200, 100);
    const renderer = new GpuGuiRenderer(gpu);
    const icon = gpu.createTexture({ width: 4, height: 4, format: 'rgba8unorm', usage: 0x04 });
    renderer.registerTexture('icon', { texture: icon, width: 4, height: 4 });
    renderer.submitGuiCommands(
      [{ kind: 'sprite', x: 0, y: 0, width: 16, height: 16, texture: 'icon', tint: [1, 1, 1, 1], opacity: 1, zIndex: 0 }],
      200,
      100,
    );
    renderer.render();
    expect(gpu.submittedCommands.filter((command) => command.op === 'draw')).toHaveLength(1);

    renderer.destroy();
    expect(gpu.textures.get(icon)?.destroyed).toBe(false);
  });

  it('follows a Scene3DRenderer target to its new texture after a resize, in every place that shows it', () => {
    const gpu = new HeadlessGpuDevice(400, 200);
    const scene3d = new Scene3DRenderer();
    scene3d.setSize(400, 200);
    scene3d.attachGpu(gpu);
    const view = scene3d.createRenderTarget(400, 200);
    const gui = new GpuGuiRenderer(gpu);
    gui.setBackdrop(view);
    gui.registerTexture('view', view);

    const scene = new Scene3D();
    const box = new MeshNode3D(boxGeometry3D(1, 1, 1), new Material3D());
    box.setPosition(0, 0, -5);
    scene.add(box);
    let painted = 0;
    const commands: GuiDrawCommand[] = [
      rect({ backdropFilter: { blur: 8 } }),
      { kind: 'sprite', x: 0, y: 0, width: 16, height: 16, texture: 'view', tint: [1, 1, 1, 1], opacity: 1, zIndex: 1 },
      {
        kind: 'surface',
        nodeId: 'mirror',
        paintKey: 'still',
        x: 20,
        y: 0,
        width: 40,
        height: 20,
        borderRadius: 0,
        onPaint: (ctx) => {
          painted++;
          ctx.drawImage(view, 0, 0, 40, 20);
        },
        opacity: 1,
        zIndex: 1,
      },
    ];
    const frame = () => {
      gpu.submittedCommands.length = 0;
      scene3d.render(scene, new PerspectiveCamera3D(), view);
      gui.submitGuiCommands(commands, 200, 100);
      gui.render();
    };
    /** The textures that the bind groups set in the last frame sample. */
    const sampled = () =>
      gpu.submittedCommands.flatMap((command) =>
        command.op === 'setBindGroup'
          ? gpu.bindGroups.get(command.bindGroup)!.entries.flatMap((entry) =>
              entry.resource.type === 'texture' ? [entry.resource.texture] : [],
            )
          : [],
      );

    frame();
    const passes = gpu.submittedCommands.flatMap((command) => (command.op === 'beginRenderPass' ? [command.desc] : []));
    expect(passes.map((pass) => pass.label)).toEqual(['scene-3d', 'gui-backdrop-blur', 'gui-backdrop-blur', 'gui']);
    expect(passes[0]!.colorAttachments[0]!.resolveTarget).toBe(view.texture);
    // Blurred as the backdrop, then shown by the sprite and by drawImage
    expect(sampled().filter((texture) => texture === view.texture)).toHaveLength(3);

    const before = view.texture;
    scene3d.resizeRenderTarget(view, 300, 150);
    frame();
    expect(painted).toBe(1);
    expect(gpu.textures.get(before)!.destroyed).toBe(true);
    expect(sampled().filter((texture) => texture === view.texture)).toHaveLength(3);
    expect(sampled().every((texture) => !gpu.textures.get(texture)!.destroyed)).toBe(true);
    gui.destroy();
    scene3d.dispose();
  });
});

describe('GuiPanel3D', () => {
  it('renders the GUI into the texture its plane shows, and maps screen points onto it', () => {
    const gpu = new HeadlessGpuDevice(800, 600);
    const panel = new GuiPanel3D(gpu, { width: 200, height: 100, worldHeight: 1, root: { store: new WorldStore() } });
    panel.render();

    const source = panel.node.material.map!.source;
    if (source.kind !== 'gpu') throw new Error('the panel shows a GPU texture');
    expect(source).toMatchObject({ width: 400, height: 200 });
    const pass = gpu.submittedCommands.find((command) => command.op === 'beginRenderPass');
    expect(pass?.desc.colorAttachments[0]).toMatchObject({ texture: source.texture, loadOp: 'clear' });

    const camera = new PerspectiveCamera3D(90, 1);
    camera.position = [0, 0, 1];
    camera.updateCameraMatrices();
    panel.node.updateMatrixWorld();
    expect(panel.pointAt(camera, 0, 0)).toEqual({ x: 100, y: 50 });
    // The panel is 2 wide and 1 high, one unit away: its top edge is halfway up the screen.
    const top = panel.pointAt(camera, 0, 0.5)!;
    expect(top.y).toBeCloseTo(0);
    expect(panel.pointAt(camera, 0, 0.6)).toBeNull();

    panel.destroy();
    expect(gpu.textures.get(source.texture)?.destroyed).toBe(true);
  });
});

describe('GpuCanvas', () => {
  it('paints over the whole window every frame', () => {
    const hal = { gpu: new HeadlessGpuDevice(), window: new HeadlessWindowSurface(320, 180) };
    const canvas = new GpuCanvas(hal);
    const sizes: number[][] = [];
    const paint = (ctx: GuiPainter, width: number, height: number): void => {
      sizes.push([width, height]);
      ctx.fillRect(0, 0, width, height);
    };
    canvas.draw(paint);
    canvas.draw(paint);
    expect(sizes).toEqual([
      [320, 180],
      [320, 180],
    ]);
    canvas.destroy();
  });
});

import { describe, expect, it } from 'vitest';
import { HeadlessGpuDevice, type GpuTextureHandle } from '@periberri/hal';
import type { GuiPainter } from '../painter.ts';
import type { GuiDrawCommand } from '../types.ts';
import { GpuGuiRenderer } from './gpuGuiRenderer.ts';
import { parseCanvasFont } from './gpuPainter.ts';
import { LoweringScratch, PAINT_INSTANCE_FLOATS, lowerCommands, type LoweredRun, type LoweringResources } from './lowering.ts';
import { canvasSweep, dashPolylines, strokeOutlines } from './pathGeometry.ts';
import { PAINT_KIND } from './shaders.ts';
import { tessellateRegions, type FillPoint, type FillTriangle } from './tessellation.ts';

const RAMP_TEXTURE = 7;
const IMAGE_TEXTURE = 9;
const TEXT_TEXTURE = 11;

function area(triangles: readonly FillTriangle[]): number {
  return triangles.reduce(
    (sum, t) => sum + Math.abs((t.p1[0] - t.p0[0]) * (t.p2[1] - t.p0[1]) - (t.p1[1] - t.p0[1]) * (t.p2[0] - t.p0[0])) / 2,
    0,
  );
}

/** Within 1%, the most a curve flattened to 0.25 target pixels loses at these sizes. */
function expectNear(actual: number, expected: number): void {
  expect(Math.abs(actual - expected) / expected).toBeLessThan(0.01);
}

function square(x: number, y: number, size: number, clockwise = true): FillPoint[] {
  const points: FillPoint[] = [
    [x, y],
    [x + size, y],
    [x + size, y + size],
    [x, y + size],
  ];
  return clockwise ? points : points.reverse();
}

const resources: LoweringResources = {
  measureText: (text, font) => text.length * font.size * 0.5,
  viewport: { width: 800, height: 600 },
  wrapText: (text) => [text],
  textLine: (text, font, scale, strokeWidth) => ({
    format: 'coverage',
    texture: TEXT_TEXTURE + strokeWidth,
    left: 0,
    top: -font.size * 0.5,
    width: text.length * font.size * 0.5,
    height: font.size,
    advance: text.length * font.size * 0.5,
  }),
  image: () => null,
  gradientRamp: () => RAMP_TEXTURE,
  imageTexture: () => IMAGE_TEXTURE,
  retainTexture: () => {},
  backdrop: () => null,
};

function textureOf(run: LoweredRun | undefined): number | undefined {
  return run && run.kind !== 'shader' ? run.texture : undefined;
}

function surface(onPaint: (ctx: GuiPainter) => void, overrides: Partial<Extract<GuiDrawCommand, { kind: 'surface' }>> = {}): GuiDrawCommand {
  return {
    kind: 'surface',
    x: 100,
    y: 50,
    width: 200,
    height: 100,
    borderRadius: 0,
    onPaint,
    opacity: 1,
    zIndex: 0,
    ...overrides,
  };
}

interface PaintTriangle {
  readonly points: readonly FillPoint[];
  readonly mask: number;
  readonly kind: number;
  readonly color: readonly number[];
  readonly map: readonly number[];
  readonly gradient: readonly number[];
  readonly clip: readonly number[];
}

function paint(onPaint: (ctx: GuiPainter) => void, overrides: Partial<Extract<GuiDrawCommand, { kind: 'surface' }>> = {}) {
  const scratch = new LoweringScratch();
  const runs = lowerCommands([surface(onPaint, overrides)], resources, 2, scratch);
  const f = scratch.paints.view;
  const triangles: PaintTriangle[] = [];
  for (let o = 0; o < f.length; o += PAINT_INSTANCE_FLOATS) {
    triangles.push({
      points: [
        [f[o]!, f[o + 1]!],
        [f[o + 2]!, f[o + 3]!],
        [f[o + 4]!, f[o + 5]!],
      ],
      mask: f[o + 6]!,
      kind: f[o + 7]!,
      color: [...f.subarray(o + 8, o + 12)],
      map: [...f.subarray(o + 12, o + 18)],
      gradient: [...f.subarray(o + 18, o + 24)],
      clip: [...f.subarray(o + 24, o + 29)],
    });
  }
  const covered = area(triangles.map((t) => ({ p0: t.points[0]!, p1: t.points[1]!, p2: t.points[2]!, boundaryMask: t.mask })));
  return { runs, triangles, area: covered };
}

describe('tessellateRegions', () => {
  it('fills a ring by evenodd and the whole square by nonzero when both squares turn the same way', () => {
    const contours = [square(0, 0, 10), square(3, 3, 4)];
    expect(area(tessellateRegions([{ contours, rule: 'evenodd' }]))).toBeCloseTo(84);
    expect(area(tessellateRegions([{ contours, rule: 'nonzero' }]))).toBeCloseTo(100);
    const hole = [square(0, 0, 10), square(3, 3, 4, false)];
    expect(area(tessellateRegions([{ contours: hole, rule: 'nonzero' }]))).toBeCloseTo(84);
  });

  it('fills both lobes of a self-crossing outline', () => {
    const bowtie: FillPoint[] = [
      [0, 0],
      [4, 4],
      [4, 0],
      [0, 4],
    ];
    expect(area(tessellateRegions([{ contours: [bowtie], rule: 'nonzero' }]))).toBeCloseTo(8);
  });

  it('keeps only what every region covers', () => {
    const triangles = tessellateRegions([
      { contours: [square(0, 0, 10)], rule: 'nonzero' },
      { contours: [square(5, 5, 10)], rule: 'nonzero' },
    ]);
    expect(area(triangles)).toBeCloseTo(25);
  });

  it('marks the sides and the open top and bottom of a rectangle, and not the inner diagonal', () => {
    const triangles = tessellateRegions([{ contours: [square(0, 0, 10)], rule: 'nonzero' }]);
    expect(triangles).toHaveLength(2);
    const marked = triangles.reduce((sum, t) => sum + (t.boundaryMask & 1) + ((t.boundaryMask >> 1) & 1) + ((t.boundaryMask >> 2) & 1), 0);
    expect(marked).toBe(4);
  });
});

describe('pathGeometry', () => {
  it('sweeps like Canvas 2D, wrapping and capping at one turn', () => {
    expect(canvasSweep(0, Math.PI / 2, false)).toBeCloseTo(Math.PI / 2);
    expect(canvasSweep(0, -Math.PI / 2, false)).toBeCloseTo(Math.PI * 1.5);
    expect(canvasSweep(0, Math.PI / 2, true)).toBeCloseTo(-Math.PI * 1.5);
    expect(canvasSweep(0, Math.PI * 5, false)).toBeCloseTo(Math.PI * 2);
  });

  it('strokes a line as a box and adds square caps past its ends', () => {
    const line = { points: [[0, 0], [10, 0]] as FillPoint[], closed: false };
    const style = { width: 2, join: 'miter', miterLimit: 10, tolerance: 0.01 } as const;
    const butt = strokeOutlines([line], { ...style, cap: 'butt' });
    expect(area(tessellateRegions([{ contours: butt, rule: 'nonzero' }]))).toBeCloseTo(20);
    const capped = strokeOutlines([line], { ...style, cap: 'square' });
    expect(area(tessellateRegions([{ contours: capped, rule: 'nonzero' }]))).toBeCloseTo(24);
  });

  it('fills the outer corner of a miter join without counting the overlap twice', () => {
    const corner = { points: [[0, 0], [10, 0], [10, 10]] as FillPoint[], closed: false };
    const pieces = strokeOutlines([corner], { width: 2, cap: 'butt', join: 'miter', miterLimit: 10, tolerance: 0.01 });
    // Two 10x2 boxes overlap in a 1x1 square, and the miter adds the 1x1 outer corner.
    expect(area(tessellateRegions([{ contours: pieces, rule: 'nonzero' }]))).toBeCloseTo(40 - 1 + 1);
  });

  it('cuts dashes across segment boundaries', () => {
    const dashes = dashPolylines([{ points: [[0, 0], [5, 0], [10, 0]], closed: false }], [3, 1]);
    expect(dashes.map((d) => d.points.map((p) => p[0]))).toEqual([[0, 3], [4, 5, 7], [8, 10]]);
  });

  const strokeArea = (lines: Parameters<typeof strokeOutlines>[0], cap: 'butt' | 'round' | 'square', join: 'miter' | 'round' | 'bevel' = 'miter') =>
    area(tessellateRegions([{ contours: strokeOutlines(lines, { width: 2, cap, join, miterLimit: 10, tolerance: 0.001 }), rule: 'nonzero' }]));

  it('draws a closed line of two points there and back, with joins at both ends', () => {
    const line = { points: [[0, 0], [10, 0]] as FillPoint[], closed: true };
    // A miter at a U-turn is past any limit, so it becomes a bevel, which adds nothing.
    expect(strokeArea([line], 'butt')).toBeCloseTo(20);
    expect(strokeArea([line], 'butt', 'round')).toBeCloseTo(20 + Math.PI, 2);
  });

  it('shows the round and square caps of lines and dashes of zero length', () => {
    const dot = { points: [[5, 5], [5, 5]] as FillPoint[], closed: false };
    expect(strokeArea([dot], 'round')).toBeCloseTo(Math.PI, 2);
    expect(strokeArea([dot], 'square')).toBeCloseTo(4);
    expect(strokeArea([dot], 'butt')).toBe(0);
    const dots = dashPolylines([{ points: [[0, 0], [10, 0]], closed: false }], [0, 4]);
    expect(strokeArea(dots, 'round')).toBeCloseTo(3 * Math.PI, 1);
  });

  it('unites closed lines drawn in opposite directions instead of cancelling them', () => {
    const square = (clockwise: boolean) => ({ points: (clockwise ? [[0, 0], [10, 0], [10, 10], [0, 10]] : [[0, 0], [0, 10], [10, 10], [10, 0]]) as FillPoint[], closed: true });
    const ring = 12 * 12 - 8 * 8;
    expect(strokeArea([square(true)], 'butt')).toBeCloseTo(ring);
    expect(strokeArea([square(true), square(false)], 'butt')).toBeCloseTo(ring);
  });
});

describe('parseCanvasFont', () => {
  it('reads weight, style, size and family, and rejects a value without a size', () => {
    expect(parseCanvasFont(`italic 700 13px 'Zen Maru Gothic', system-ui, sans-serif`)).toMatchObject({
      family: `'Zen Maru Gothic', system-ui, sans-serif`,
      size: 13,
      weight: 700,
      style: 'italic',
    });
    expect(parseCanvasFont('bold 12pt/1.5 serif')).toMatchObject({ size: 16, weight: 'bold', family: 'serif' });
    expect(parseCanvasFont('sans-serif')).toBeNull();
  });
});

describe('GpuPainter', () => {
  it('fills in the box of the surface, clipped to the box, with the box opacity as its starting alpha', () => {
    const { runs, triangles, area: covered } = paint(
      (ctx) => {
        ctx.fillStyle = 'rgb(255 0 0 / 0.5)';
        ctx.fillRect(10, 10, 20, 30);
      },
      { opacity: 0.5, borderRadius: 4 },
    );
    expect(runs).toEqual([{ kind: 'paint', texture: 0, firstInstance: 0, instanceCount: 2 }]);
    expect(covered).toBeCloseTo(600);
    const xs = triangles.flatMap((t) => t.points.map((p) => p[0]));
    expect(Math.min(...xs)).toBeCloseTo(110);
    expect(triangles[0]!.kind).toBe(PAINT_KIND.solid);
    expect(triangles[0]!.color).toEqual([1, 0, 0, 0.25]);
    expect(triangles[0]!.clip).toEqual([200, 100, 100, 50, 4]);
  });

  it('applies transforms to paths and restores them, with the clip, on restore', () => {
    const { area: covered, triangles } = paint((ctx) => {
      ctx.save();
      ctx.translate(50, 0);
      ctx.scale(2, 2);
      ctx.beginPath();
      ctx.rect(0, 0, 10, 10);
      ctx.clip();
      ctx.fillRect(5, 5, 10, 10);
      ctx.restore();
      ctx.fillRect(0, 0, 1, 1);
    });
    // The clipped fill is a 10x10 square at (160, 60), and the last fill is unclipped.
    expect(covered).toBeCloseTo(100 + 1);
    const xs = triangles.flatMap((t) => t.points.map((p) => p[0]));
    expect(Math.max(...xs)).toBeCloseTo(170);
  });

  it('fills paths by the rule asked for', () => {
    const ring = (rule: 'nonzero' | 'evenodd') =>
      paint((ctx) => {
        ctx.beginPath();
        ctx.arc(50, 50, 40, 0, Math.PI * 2);
        ctx.arc(50, 50, 20, 0, Math.PI * 2);
        ctx.fill(rule);
      }).area;
    expectNear(ring('nonzero'), Math.PI * 1600);
    expectNear(ring('evenodd'), Math.PI * 1200);
  });

  it('rounds corners with roundRect and arcTo', () => {
    const rounded = paint((ctx) => {
      ctx.beginPath();
      ctx.roundRect(0, 0, 40, 20, 10);
      ctx.fill();
    }).area;
    expectNear(rounded, 800 - (400 - Math.PI * 100));
    const arced = paint((ctx) => {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arcTo(20, 0, 20, 20, 10);
      ctx.lineTo(20, 20);
      ctx.lineTo(0, 20);
      ctx.fill();
    }).area;
    expectNear(arced, 400 - (100 - Math.PI * 25));
  });

  it('strokes with the line width in the space of the transform', () => {
    const { area: covered } = paint((ctx) => {
      ctx.scale(2, 2);
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(0, 10);
      ctx.lineTo(20, 10);
      ctx.stroke();
    });
    expect(covered).toBeCloseTo(40 * 6);
  });

  it('maps the viewport to the painter space for gradients', () => {
    const { triangles, runs } = paint((ctx) => {
      const gradient = ctx.createLinearGradient(0, 0, 10, 0);
      gradient.addColorStop(0, '#000');
      gradient.addColorStop(1, '#fff');
      ctx.fillStyle = gradient;
      ctx.globalAlpha = 0.5;
      ctx.fillRect(0, 0, 10, 10);
    });
    expect(textureOf(runs[0])).toBe(RAMP_TEXTURE);
    expect(triangles[0]!.kind).toBe(PAINT_KIND.linearGradient);
    expect(triangles[0]!.color).toEqual([1, 1, 1, 0.5]);
    // The surface sits at (100, 50), so the map moves the viewport back by that much.
    triangles[0]!.map.forEach((value, i) => expect(value).toBeCloseTo([1, 0, 0, 1, -100, -50][i]!));
    expect(triangles[0]!.gradient).toEqual([0, 0, 10, 0, 0, 0]);
  });

  it('draws a GpuImage through texture coordinates of the source rectangle', () => {
    const image = { texture: 3 as GpuTextureHandle, width: 64, height: 32 };
    const { triangles, runs, area: covered } = paint((ctx) => ctx.drawImage(image, 16, 0, 32, 32, 0, 0, 64, 64));
    expect(textureOf(runs[0])).toBe(IMAGE_TEXTURE);
    expect(covered).toBeCloseTo(64 * 64);
    const [a, b, c, d, tx, ty] = triangles[0]!.map;
    // The top-left of the destination, at (100, 50) in the viewport, samples the source at (16, 0).
    expect(a! * 100 + c! * 50 + tx!).toBeCloseTo(16 / 64);
    expect(b! * 100 + d! * 50 + ty!).toBeCloseTo(0);
    expect(a! * 164 + c! * 114 + tx!).toBeCloseTo(48 / 64);
    expect(() => paint((ctx) => ctx.drawImage({ width: 1, height: 1 }, 0, 0))).toThrow(TypeError);
  });

  it('places text by its alignment and baseline, and strokes it with the line width', () => {
    const { triangles, runs } = paint((ctx) => {
      ctx.font = '20px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#00f';
      ctx.fillText('abcd', 40, 30);
      ctx.lineWidth = 2;
      ctx.strokeText('ab', 0, 0);
    });
    expect(runs.map(textureOf)).toEqual([TEXT_TEXTURE, TEXT_TEXTURE + 2]);
    const fill = triangles.filter((t) => t.kind === PAINT_KIND.glyph).slice(0, 2);
    const xs = fill.flatMap((t) => t.points.map((p) => p[0]));
    const ys = fill.flatMap((t) => t.points.map((p) => p[1]));
    // 'abcd' is 40 wide and 20 tall around (140, 80).
    expect([Math.min(...xs), Math.max(...xs)]).toEqual([120, 160]);
    expect([Math.min(...ys), Math.max(...ys)]).toEqual([70, 90]);
    expect(fill[0]!.color).toEqual([0, 0, 1, 1]);
  });

  it('measures text with the em box of the baseline', () => {
    paint((ctx) => {
      ctx.font = '10px sans-serif';
      const metrics = ctx.measureText('abc');
      expect(metrics.width).toBe(15);
      expect(metrics.actualBoundingBoxAscent).toBeCloseTo(8);
      expect(metrics.actualBoundingBoxDescent).toBeCloseTo(2);
    });
  });
});

describe('GpuPainter edge cases', () => {
  it('mirrors the radii of a roundRect with a negative width like Canvas 2D', () => {
    const corners = (draw: (ctx: GuiPainter) => void) =>
      paint(draw).triangles.flatMap((t) => t.points.map((p) => `${Math.round(p[0])},${Math.round(p[1])}`));
    const mirrored = corners((ctx) => {
      ctx.beginPath();
      ctx.roundRect(100, 0, -100, 50, [20, 0, 0, 0]);
      ctx.fill();
    });
    // The surface sits at (100, 50): the top-left corner is square and the top-right is round.
    expect(mirrored).toContain('100,50');
    expect(mirrored).not.toContain('200,50');
  });

  it('asks for colour glyphs only when filling, and draws an rgba line in its own colours', () => {
    const fills: unknown[] = [];
    const scratch = new LoweringScratch();
    lowerCommands(
      [
        surface((ctx) => {
          ctx.fillStyle = 'rgb(255 0 0 / 0.5)';
          ctx.fillText('🔫', 0, 0);
          ctx.strokeText('🔫', 0, 0);
        }),
      ],
      {
        ...resources,
        textLine: (text, font, scale, strokeWidth, blur, fill) => {
          fills.push(fill);
          return { ...resources.textLine(text, font, scale, strokeWidth, blur, fill)!, format: fill ? 'rgba' : 'coverage' };
        },
      },
      1,
      scratch,
    );
    expect(fills).toEqual([[1, 0, 0, 0.5], null]);
    const f = scratch.paints.view;
    expect([f[7], ...f.subarray(8, 12)]).toEqual([PAINT_KIND.image, 1, 1, 1, 0.5]);
  });
});

describe('surfaces with a paintKey', () => {
  function frames(keys: readonly unknown[], moveOn?: number) {
    const scratch = new LoweringScratch();
    const retained: number[] = [];
    let painted = 0;
    const instances: number[][] = [];
    keys.forEach((paintKey, frame) => {
      const command = surface(
        (ctx) => {
          painted++;
          ctx.font = '10px sans-serif';
          ctx.fillText('hp', 0, 10);
        },
        { paintKey, nodeId: 'hud', x: frame === moveOn ? 120 : 100 },
      );
      lowerCommands([command], { ...resources, retainTexture: (texture) => retained.push(texture) }, 2, scratch);
      instances.push([...scratch.paints.view]);
    });
    return { painted, retained, instances, scratch };
  }

  it('paints once while the key stays, and draws the same triangles again', () => {
    const { painted, retained, instances } = frames(['a', 'a', 'a']);
    expect(painted).toBe(1);
    expect(instances[2]).toEqual(instances[0]);
    expect(retained).toEqual([TEXT_TEXTURE, TEXT_TEXTURE]);
  });

  it('paints again when the key changes or the box moves, and every frame without a key', () => {
    expect(frames(['a', 'b', 'b']).painted).toBe(2);
    expect(frames(['a', 'a', 'a'], 1).painted).toBe(3);
    expect(frames([undefined, undefined]).painted).toBe(2);
  });

  it('forgets a painting when its surface is gone or its texture is freed', () => {
    const { scratch } = frames(['a']);
    expect(scratch.surfacePaintings.size).toBe(1);
    scratch.forgetTexture(TEXT_TEXTURE);
    expect(scratch.surfacePaintings.size).toBe(0);
    const gone = frames(['a']).scratch;
    lowerCommands([], resources, 2, gone);
    expect(gone.surfacePaintings.size).toBe(0);
  });
});

describe('GpuGuiRenderer surfaces', () => {
  it('draws painted triangles with the paint pipeline in paint order', () => {
    const gpu = new HeadlessGpuDevice(400, 200);
    const renderer = new GpuGuiRenderer(gpu, { textRasterizer: { measure: () => 0, rasterize: () => null } });
    renderer.submitGuiCommands([surface((ctx) => ctx.fillRect(0, 0, 10, 10))], 400, 200);
    renderer.render();
    const draws = gpu.submittedCommands.filter((cmd) => cmd.op === 'draw');
    expect(draws).toEqual([{ op: 'draw', vertexCount: 3, instanceCount: 2, firstVertex: 0, firstInstance: 0 }]);
    const pipelines = gpu.submittedCommands.flatMap((cmd) => (cmd.op === 'setPipeline' ? [gpu.pipelines.get(cmd.pipeline)!.label] : []));
    expect(pipelines).toEqual(['gui-paint']);
  });
});

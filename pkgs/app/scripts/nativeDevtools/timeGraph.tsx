/** @jsxImportSource @periberri/gui */
import { Box, useMemo, type GuiShader } from '@periberri/gui';
import type { Palette } from './look.ts';

/** Most values of one graph. */
const GRAPH_CAPACITY = 256;
const HEADER_LENGTH = 6 * 4;
/** The top of the graph is at least this many times the budget. */
const BUDGETS_AT_TOP = 2.5;

/** `guiParams` holds how many values there are, the one at the top and the budget, then five colors, then the values. */
const CODE = /* wgsl */ `
fn valueAt(index: i32) -> f32 {
  let i = clamp(index, 0, i32(guiParams[0].x) - 1);
  return guiParams[6 + i / 4][i % 4];
}
fn shade(input: GuiShaderInput) -> vec4f {
  let count = guiParams[0].x;
  if (count < 2.0) { return vec4f(0.0); }
  let size = input.size;
  let gap = size.x / (count - 1.0);
  let x = clamp(input.position.x / gap, 0.0, count - 1.0);
  let t = fract(x);
  let before = min(valueAt(i32(x)), guiParams[0].y);
  let after = min(valueAt(i32(x) + 1), guiParams[0].y);
  let scale = size.y / guiParams[0].y;
  let curve = size.y - mix(before, after, t * t * (3.0 - 2.0 * t)) * scale;
  let slope = (after - before) * scale * 6.0 * t * (1.0 - t) / gap;
  let budget = size.y - guiParams[0].z * scale;
  let y = input.position.y;
  let pixel = 1.0 / input.pixelRatio;
  let isOver = curve < budget && y < budget;

  var color = vec4f(0.0);
  let inside = clamp((y - curve) / pixel + 0.5, 0.0, 1.0);
  color = select(guiParams[2], guiParams[4], isOver) * inside;
  let halfWidth = select(0.75, 1.0, isOver);
  let away = abs(y - curve) / sqrt(1.0 + slope * slope);
  let line = clamp((halfWidth - away) / pixel + 0.5, 0.0, 1.0);
  color = mix(color, select(guiParams[1], guiParams[3], isOver), line);
  let isDot = abs(y - budget) < 0.6 && fract(input.position.x / 5.0) < 0.28;
  if (guiParams[0].z > 0.0 && isDot) { color = guiParams[5]; }
  return color;
}
`;

const toColor = (hex: string): number[] => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16) / 255).concat(1);

export interface TimeGraphProps {
  readonly palette: Palette;
  readonly width: number;
  readonly height: number;
  readonly length: number;
  readonly readTime: (index: number) => number;
  /** Times over it stand out. */
  readonly budget: number;
  /** Steps back behind something that is selected. */
  readonly isDimmed: boolean;
}

/** The milliseconds at the top of a graph. */
export const graphTop = (longest: number, budget: number): number => Math.max(budget * BUDGETS_AT_TOP, longest);

/** A line through times, with an area under it. */
export function TimeGraph({ palette, width, height, length, readTime, budget, isDimmed }: TimeGraphProps) {
  const params = useMemo(() => new Float32Array(HEADER_LENGTH + GRAPH_CAPACITY), []);
  let longest = 0;
  for (let i = 0; i < length; i++) {
    const time = readTime(i);
    params[HEADER_LENGTH + i] = time;
    longest = Math.max(longest, time);
  }
  const { dimLine, dimArea, graphLine, graphArea, slowBar, slowArea, secondary } = palette;
  const colors = [isDimmed ? dimLine : graphLine, isDimmed ? dimArea : graphArea, slowBar, slowArea, secondary];
  params.set([length, graphTop(longest, budget), budget, 0, ...colors.flatMap(toColor)]);
  const shader: GuiShader = { code: CODE, params };
  return <Box style={{ position: 'absolute', left: 0, top: 0, width, height, shader }} />;
}

/**
 * 2D affine maps for placing GUI geometry in the viewport.
 */

import type { FillPoint } from './tessellation.ts';

/** 2D affine map `[a c tx; b d ty]`, in the argument order of Canvas 2D `setTransform`. */
export type Affine = readonly [a: number, b: number, c: number, d: number, tx: number, ty: number];

export const IDENTITY: Affine = [1, 0, 0, 1, 0, 0];

/** The map that applies `n` first and `m` second. */
export function multiply(m: Affine, n: Affine): Affine {
  return [
    m[0] * n[0] + m[2] * n[1],
    m[1] * n[0] + m[3] * n[1],
    m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3],
    m[0] * n[4] + m[2] * n[5] + m[4],
    m[1] * n[4] + m[3] * n[5] + m[5],
  ];
}

export function apply(m: Affine, x: number, y: number): FillPoint {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/** The square root of the area scale, which is the length scale of a map without shear. */
export function scaleOf(m: Affine): number {
  return Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));
}

/** The inverse map, or null when `m` flattens the plane. */
export function invert(m: Affine): Affine | null {
  const det = m[0] * m[3] - m[1] * m[2];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const a = m[3] / det;
  const b = -m[1] / det;
  const c = -m[2] / det;
  const d = m[0] / det;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

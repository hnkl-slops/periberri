export type CubicBezier = readonly [number, number, number, number];

export type CurvePresetName =
  | "linear"
  | "outQuad"
  | "inOutSine"
  | "inQuad"
  | "inOutQuad"
  | "outCubic"
  | "outBack";

export const CURVE_PRESETS: Record<CurvePresetName, CubicBezier> = {
  linear: [0, 0, 1, 1],
  outQuad: [0.25, 0.46, 0.45, 0.94],
  inOutSine: [0.37, 0, 0.63, 1],
  inQuad: [0.55, 0.085, 0.68, 0.53],
  inOutQuad: [0.455, 0.03, 0.515, 0.955],
  outCubic: [0.215, 0.61, 0.355, 1],
  outBack: [0.34, 1.56, 0.64, 1],
};

export type AdsrEnvelope = {
  /** Attack duration in seconds (0..maxStageSec). */
  attack: number;
  /** Decay duration in seconds (0..maxStageSec). */
  decay: number;
  /** Sustain amplitude level (0..1). */
  sustain: number;
  /** Release duration in seconds (0..maxStageSec). */
  release: number;
};

export type AdsrPresetName = "pluck" | "pad" | "percussive" | "organ";

export const ADSR_PRESETS: Record<AdsrPresetName, AdsrEnvelope> = {
  pluck: { attack: 0.01, decay: 0.22, sustain: 0.15, release: 0.18 },
  pad: { attack: 0.35, decay: 0.3, sustain: 0.75, release: 0.45 },
  percussive: { attack: 0.005, decay: 0.12, sustain: 0.0, release: 0.08 },
  organ: { attack: 0.02, decay: 0.05, sustain: 0.95, release: 0.1 },
};

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

/**
 * Evaluates a cubic-bezier easing curve `(0,0) -> (x1,y1) -> (x2,y2) -> (1,1)`
 * for normalized progress `x` in `[0, 1]` using Newton-Raphson iteration.
 */
export function evaluateCubicBezier(bezier: CubicBezier, x: number): number {
  const [x1, y1, x2, y2] = bezier;
  const target = clamp(x, 0, 1);
  if (target === 0 || target === 1) return target;

  const sampleX = (t: number) =>
    3 * (1 - t) * (1 - t) * t * x1 + 3 * (1 - t) * t * t * x2 + t * t * t;
  const sampleDerivX = (t: number) =>
    3 * (1 - t) * (1 - t) * x1 +
    6 * (1 - t) * t * (x2 - x1) +
    3 * t * t * (1 - x2);
  const sampleY = (t: number) =>
    3 * (1 - t) * (1 - t) * t * y1 + 3 * (1 - t) * t * t * y2 + t * t * t;

  let t = target;
  for (let i = 0; i < 6; i++) {
    const err = sampleX(t) - target;
    if (Math.abs(err) < 1e-5) break;
    const d = sampleDerivX(t);
    if (Math.abs(d) < 1e-6) break;
    t = clamp(t - err / d, 0, 1);
  }
  return sampleY(t);
}

/**
 * Deterministic Physical Modal DSP Synthesizer (inspired by `tools/sfx/dsp.ts`).
 * Uses `@periberri/core`'s `Rng` (mulberry32) so Native and Web produce bit-for-bit
 * identical 48kHz stereo `Float32Array` waveforms.
 */

import { Rng, clamp } from '@periberri/core';
import { AUDIO_SAMPLE_RATE } from '@periberri/hal';

export const DSP_SAMPLE_RATE = AUDIO_SAMPLE_RATE;
export const SPEED_OF_SOUND = 343;
const HEAD_RADIUS = 0.0875;
const RADIATION_CORNER_HZ = 2200;

export interface StereoBuffer {
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly sampleRate: number;
}

/** One vibration mode of a struck object. */
export interface Mode {
  readonly freq: number;
  /** Exponential decay time constant in seconds. */
  readonly decay: number;
  readonly amp: number;
}

export interface Material {
  readonly youngs: number;
  readonly density: number;
  readonly poisson: number;
}

export const GLASS: Material = { youngs: 70e9, density: 2500, poisson: 0.22 };
export const CONCRETE: Material = { youngs: 30e9, density: 2400, poisson: 0.2 };
export const STEEL: Material = { youngs: 200e9, density: 7800, poisson: 0.3 };
export const ABS: Material = { youngs: 2.3e9, density: 1050, poisson: 0.35 };
export const WOOD: Material = { youngs: 11e9, density: 600, poisson: 0.3 };
export const RUBBER: Material = { youngs: 2e6, density: 1100, poisson: 0.49 };
export const BRASS: Material = { youngs: 100e9, density: 8500, poisson: 0.34 };

/** One delayed, attenuated early room reflection (image source). */
export interface Reflection {
  readonly delay: number;
  readonly gain: number;
  readonly order: number;
  /** Azimuth in radians (`0` ahead, positive right, negative left). */
  readonly azimuth: number;
}

export interface AdsrEnvelope {
  readonly attack: number;
  readonly decay: number;
  readonly sustain: number;
  readonly release: number;
}

export function secondsToSamples(seconds: number, sampleRate = DSP_SAMPLE_RATE): number {
  return Math.max(0, Math.round(seconds * sampleRate));
}

export function createMonoSignal(seconds: number, sampleRate = DSP_SAMPLE_RATE): Float32Array {
  return new Float32Array(secondsToSamples(seconds, sampleRate));
}

export function createStereoBuffer(seconds: number, sampleRate = DSP_SAMPLE_RATE): StereoBuffer {
  const len = secondsToSamples(seconds, sampleRate);
  return {
    left: new Float32Array(len),
    right: new Float32Array(len),
    sampleRate,
  };
}

/** Safe additive sample mixer ignoring out-of-bounds indices. */
export function mixSample(out: Float32Array, index: number, value: number): void {
  if (index < 0 || index >= out.length) return;
  out[index] = out[index]! + value;
}

/**
 * Friedlander blast wave: instant overpressure falling past zero into a longer negative phase.
 */
export function friedlander(t: number, duration: number): number {
  if (t < 0 || duration <= 0) return 0;
  return (1 - t / duration) * Math.exp((-1.8 * t) / duration);
}

/**
 * Relative amplitude imparted by a half-sine contact force of duration `contact` seconds
 * onto a vibrational mode at `freq` Hz.
 */
export function contactGain(freq: number, contact: number): number {
  const x = 2 * freq * contact;
  if (Math.abs(1 - x * x) < 1e-6) return Math.PI / 4;
  return Math.abs(Math.cos((Math.PI * x) / 2) / (1 - x * x));
}

/**
 * Surface-to-pressure acoustic radiation weighting (6 dB/oct rise below `RADIATION_CORNER_HZ`,
 * leveling off above ka = 1).
 */
export function radiationGain(freq: number): number {
  return (freq / 1000) / Math.sqrt(1 + (freq / RADIATION_CORNER_HZ) ** 2);
}

/**
 * Adds modal impact synthesis for `modes` struck at `start` seconds with contact time `contact`.
 */
export function strike(
  out: Float32Array,
  start: number,
  modes: readonly Mode[],
  contact: number,
  gain = 1,
  sampleRate = DSP_SAMPLE_RATE,
): void {
  const first = secondsToSamples(start, sampleRate);
  const nyquistLimit = sampleRate * 0.46;
  for (let m = 0; m < modes.length; m++) {
    const mode = modes[m]!;
    if (mode.freq <= 0 || mode.freq >= nyquistLimit || mode.decay <= 0) continue;
    const level = gain * mode.amp * contactGain(mode.freq, contact) * radiationGain(mode.freq);
    const omega = (2 * Math.PI * mode.freq) / sampleRate;
    const invDecaySamples = 1 / (mode.decay * sampleRate);
    const length = Math.min(out.length - first, secondsToSamples(mode.decay * 7, sampleRate));
    for (let i = 0; i < length; i++) {
      mixSample(out, first + i, level * Math.sin(omega * i) * Math.exp(-i * invDecaySamples));
    }
  }
}

/** Bending modes of a thin simply-supported rectangular plate (Kirchhoff solution). */
export function rectangularPlateModes(
  width: number,
  height: number,
  thickness: number,
  material: Material,
  strikeX: number,
  strikeY: number,
  lossFactor: number,
  sampleRate = DSP_SAMPLE_RATE,
): Mode[] {
  const { youngs, density, poisson } = material;
  const kappa = Math.sqrt(
    (youngs * thickness * thickness) / (12 * (1 - poisson * poisson) * density),
  );
  const nyquist = sampleRate * 0.5;
  const modes: Mode[] = [];
  for (let m = 1; ; m++) {
    if ((Math.PI / 2) * kappa * (m / width) ** 2 >= nyquist) break;
    for (let n = 1; ; n++) {
      const freq = (Math.PI / 2) * kappa * ((m / width) ** 2 + (n / height) ** 2);
      if (freq >= nyquist) break;
      const amp = Math.sin((m * Math.PI * strikeX) / width) * Math.sin((n * Math.PI * strikeY) / height);
      modes.push({ freq, decay: 1 / (Math.PI * freq * lossFactor), amp });
    }
  }
  return modes;
}

/** Hertz contact duration of a striker hitting a flat surface at `speed` m/s. */
export function hertzContact(
  mass: number,
  radius: number,
  body: Material,
  against: Material,
  speed: number,
): number {
  const compliance =
    (1 - body.poisson * body.poisson) / body.youngs +
    (1 - against.poisson * against.poisson) / against.youngs;
  return 2.87 * ((mass * mass * compliance * compliance) / (radius * speed)) ** 0.2;
}

/** Evaluates a standard linear ADSR envelope at time `t` for a gate lasting `gateDuration` seconds. */
export function evaluateAdsr(env: AdsrEnvelope, t: number, gateDuration: number): number {
  if (t < 0) return 0;
  const sustain = clamp(env.sustain, 0, 1);
  if (t <= gateDuration) {
    if (env.attack > 0 && t < env.attack) {
      return t / env.attack;
    }
    const decayElapsed = t - env.attack;
    if (env.decay > 0 && decayElapsed < env.decay) {
      return 1 - (1 - sustain) * (decayElapsed / env.decay);
    }
    return sustain;
  }
  const relElapsed = t - gateDuration;
  if (env.release <= 0 || relElapsed >= env.release) return 0;
  // Compute level at gate-off so short notes release smoothly without clicks
  let gateLevel = sustain;
  if (env.attack > 0 && gateDuration < env.attack) {
    gateLevel = gateDuration / env.attack;
  } else if (env.decay > 0 && gateDuration - env.attack < env.decay) {
    gateLevel = 1 - (1 - sustain) * ((gateDuration - env.attack) / env.decay);
  }
  return gateLevel * (1 - relElapsed / env.release);
}

/** First-order low-pass filter (`Float32Array` output). */
export function lowpass(
  input: Float32Array,
  cutoffHz: number,
  sampleRate = DSP_SAMPLE_RATE,
): Float32Array {
  const out = new Float32Array(input.length);
  const a = 1 - Math.exp((-2 * Math.PI * clamp(cutoffHz, 20, sampleRate * 0.45)) / sampleRate);
  let y = 0;
  for (let i = 0; i < input.length; i++) {
    y += a * (input[i]! - y);
    out[i] = y;
  }
  return out;
}

/** First-order high-pass filter. */
export function highpass(
  input: Float32Array,
  cutoffHz: number,
  sampleRate = DSP_SAMPLE_RATE,
): Float32Array {
  const low = lowpass(input, cutoffHz, sampleRate);
  const out = new Float32Array(input.length);
  for (let i = 0; i < input.length; i++) {
    out[i] = input[i]! - low[i]!;
  }
  return out;
}

/** Two-pole resonator normalized to unity gain at resonance. */
export function resonate(
  input: Float32Array,
  freqHz: number,
  q: number,
  sampleRate = DSP_SAMPLE_RATE,
): Float32Array {
  const out = new Float32Array(input.length);
  const omega = (2 * Math.PI * freqHz) / sampleRate;
  const r = Math.exp(-omega / (2 * Math.max(0.5, q)));
  const norm = (1 - r) * Math.sqrt(Math.max(1e-8, 1 - 2 * r * Math.cos(2 * omega) + r * r));
  const c1 = 2 * r * Math.cos(omega);
  const c2 = r * r;
  let y1 = 0;
  let y2 = 0;
  for (let i = 0; i < input.length; i++) {
    const y = norm * input[i]! + c1 * y1 - c2 * y2;
    y2 = y1;
    y1 = y;
    out[i] = y;
  }
  return out;
}

/**
 * Places a mono signal into a stereo buffer at `azimuth` radians (`0` center, `+` right, `-` left)
 * using Woodworth interaural time difference and head-shadow low-pass filtering.
 */
export function placeStereo(
  out: StereoBuffer,
  input: Float32Array,
  startSec = 0,
  azimuth = 0,
  gain = 1,
): void {
  const sampleRate = out.sampleRate;
  const side = Math.sin(azimuth);
  const absSide = Math.abs(side);
  const lateral = Math.asin(absSide);
  const itdSamples = secondsToSamples((HEAD_RADIUS / SPEED_OF_SOUND) * (lateral + absSide), sampleRate);
  const shadowed = absSide > 0.05 ? lowpass(input, 20000 - 16000 * absSide, sampleRate) : input;
  const farGain = gain * (1 - 0.25 * absSide);
  const first = secondsToSamples(startSec, sampleRate);
  const near = side >= 0 ? out.right : out.left;
  const far = side >= 0 ? out.left : out.right;
  for (let i = 0; i < input.length; i++) {
    mixSample(near, first + i, gain * input[i]!);
    mixSample(far, first + itdSamples + i, farGain * shadowed[i]!);
  }
}

/**
 * Early room reflection delay mixer: delays and progressively darkens each bounce order
 * before spatializing into the stereo output buffer.
 */
export function applyEarlyReflections(
  out: StereoBuffer,
  input: Float32Array,
  startSec: number,
  reflections: readonly Reflection[],
): void {
  const darkenedByOrder = new Map<number, Float32Array>();
  for (let i = 0; i < reflections.length; i++) {
    const refl = reflections[i]!;
    let filtered = darkenedByOrder.get(refl.order);
    if (!filtered) {
      filtered = lowpass(input, 20000 / (1 + 0.15 * Math.max(0, refl.order)), out.sampleRate);
      darkenedByOrder.set(refl.order, filtered);
    }
    placeStereo(out, filtered, startSec + refl.delay, refl.azimuth, refl.gain);
  }
}

// ---------------------------------------------------------------------------
// Multi-Layer Deterministic Procedural SFX Synthesizer
// ---------------------------------------------------------------------------

export type SfxLayerSpec =
  | {
      readonly kind: 'modal';
      readonly start?: number;
      readonly modes: readonly Mode[];
      readonly contact: number;
      readonly gain?: number;
      readonly azimuth?: number;
      readonly adsr?: AdsrEnvelope;
      readonly gateDuration?: number;
    }
  | {
      readonly kind: 'blast';
      readonly start?: number;
      readonly duration: number;
      readonly gain?: number;
      readonly azimuth?: number;
      readonly adsr?: AdsrEnvelope;
    }
  | {
      readonly kind: 'noise';
      readonly start?: number;
      readonly duration: number;
      readonly cutoffHz?: number;
      readonly resonatorHz?: number;
      readonly resonatorQ?: number;
      readonly gain?: number;
      readonly azimuth?: number;
      readonly adsr: AdsrEnvelope;
      readonly gateDuration?: number;
    }
  | {
      readonly kind: 'tone';
      readonly start?: number;
      readonly freqHz: number;
      readonly duration: number;
      readonly gain?: number;
      readonly azimuth?: number;
      readonly adsr: AdsrEnvelope;
      readonly gateDuration?: number;
    };

export interface SfxRecipe {
  readonly duration: number;
  readonly seed?: number;
  readonly layers: readonly SfxLayerSpec[];
  readonly reflections?: readonly Reflection[];
  readonly normalizePeak?: number;
}

/**
 * Renders a deterministic multi-layer procedural SFX recipe (modal strike, Friedlander blast,
 * filtered noise, pitched tone, ADSR envelopes, and early room reflections) into a 48kHz stereo
 * `Float32Array` buffer using `@periberri/core`'s `Rng`.
 */
export function synthesizeSfx(recipe: SfxRecipe, sampleRate = DSP_SAMPLE_RATE): StereoBuffer {
  const rng = new Rng(recipe.seed ?? 0x12345678);
  const out = createStereoBuffer(recipe.duration, sampleRate);
  const totalSamples = out.left.length;
  const monoMix = new Float32Array(totalSamples);

  for (let l = 0; l < recipe.layers.length; l++) {
    const layer = recipe.layers[l]!;
    const startSec = layer.start ?? 0;
    const gain = layer.gain ?? 1;
    const azimuth = layer.azimuth ?? 0;
    const layerBuf = new Float32Array(totalSamples);

    if (layer.kind === 'modal') {
      strike(layerBuf, startSec, layer.modes, layer.contact, gain, sampleRate);
      if (layer.adsr) {
        const gate = layer.gateDuration ?? Math.max(0, recipe.duration - startSec - layer.adsr.release);
        for (let i = 0; i < totalSamples; i++) {
          const t = i / sampleRate - startSec;
          layerBuf[i] = layerBuf[i]! * evaluateAdsr(layer.adsr, t, gate);
        }
      }
    } else if (layer.kind === 'blast') {
      const startSample = secondsToSamples(startSec, sampleRate);
      const len = Math.min(totalSamples - startSample, secondsToSamples(layer.duration * 6, sampleRate));
      for (let i = 0; i < len; i++) {
        const t = i / sampleRate;
        const env = layer.adsr ? evaluateAdsr(layer.adsr, t, layer.duration) : 1;
        layerBuf[startSample + i] = gain * friedlander(t, layer.duration) * env;
      }
    } else if (layer.kind === 'noise') {
      const startSample = secondsToSamples(startSec, sampleRate);
      const len = Math.min(totalSamples - startSample, secondsToSamples(layer.duration, sampleRate));
      let raw: Float32Array = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        raw[i] = rng.next() * 2 - 1;
      }
      if (layer.cutoffHz !== undefined) {
        raw = lowpass(raw, layer.cutoffHz, sampleRate);
      }
      if (layer.resonatorHz !== undefined) {
        raw = resonate(raw, layer.resonatorHz, layer.resonatorQ ?? 4, sampleRate);
      }
      const gate = layer.gateDuration ?? Math.max(0, layer.duration - layer.adsr.release);
      for (let i = 0; i < len; i++) {
        const env = evaluateAdsr(layer.adsr, i / sampleRate, gate);
        layerBuf[startSample + i] = gain * raw[i]! * env;
      }
    } else if (layer.kind === 'tone') {
      const startSample = secondsToSamples(startSec, sampleRate);
      const len = Math.min(totalSamples - startSample, secondsToSamples(layer.duration, sampleRate));
      const omega = (2 * Math.PI * layer.freqHz) / sampleRate;
      const gate = layer.gateDuration ?? Math.max(0, layer.duration - layer.adsr.release);
      for (let i = 0; i < len; i++) {
        const env = evaluateAdsr(layer.adsr, i / sampleRate, gate);
        layerBuf[startSample + i] = gain * Math.sin(omega * i) * env;
      }
    }

    placeStereo(out, layerBuf, 0, azimuth, 1);
    for (let i = 0; i < totalSamples; i++) {
      monoMix[i] = monoMix[i]! + layerBuf[i]!;
    }
  }

  if (recipe.reflections && recipe.reflections.length > 0) {
    applyEarlyReflections(out, monoMix, 0, recipe.reflections);
  }

  if (recipe.normalizePeak !== undefined && recipe.normalizePeak > 0) {
    let peak = 0;
    for (let i = 0; i < totalSamples; i++) {
      peak = Math.max(peak, Math.abs(out.left[i]!), Math.abs(out.right[i]!));
    }
    if (peak > 1e-8) {
      const scale = recipe.normalizePeak / peak;
      for (let i = 0; i < totalSamples; i++) {
        out.left[i] = out.left[i]! * scale;
        out.right[i] = out.right[i]! * scale;
      }
    }
  }

  return out;
}

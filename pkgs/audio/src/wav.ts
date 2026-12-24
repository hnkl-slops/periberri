import { AUDIO_SAMPLE_RATE } from '@periberri/hal';
import type { AudioClip } from './mixer.ts';

/** The start and the length of the chunk `name` of a RIFF file. */
function findChunk(view: DataView, name: string): { start: number; length: number } {
  for (let at = 12; at + 8 <= view.byteLength; ) {
    const length = view.getUint32(at + 4, true);
    const id = String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
    if (id === name) return { start: at + 8, length: Math.min(length, view.byteLength - at - 8) };
    at += 8 + length + (length % 2);
  }
  throw new Error(`The WAV file has no "${name}" chunk`);
}

/** Reads a WAV file of 16-bit samples, one or two channels, and brings it to `sampleRate`, the rate of the mixer. */
export function decodeWav(bytes: Uint8Array, sampleRate = AUDIO_SAMPLE_RATE): AudioClip {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const format = findChunk(view, 'fmt ');
  const channels = view.getUint16(format.start + 2, true);
  const rate = view.getUint32(format.start + 4, true);
  const bits = view.getUint16(format.start + 14, true);
  if (view.getUint16(format.start, true) !== 1 || bits !== 16 || channels < 1 || channels > 2) {
    throw new Error(`Only 16-bit PCM WAV files of one or two channels can be read, not ${bits} bits and ${channels} channels`);
  }
  const data = findChunk(view, 'data');
  // A copy, because the samples may start at an odd address inside an archive.
  const samples = new Int16Array(bytes.slice(data.start, data.start + data.length - (data.length % 2)).buffer);
  const frames = Math.floor(samples.length / channels);
  const left = resample(everyOther(samples, frames, channels, 0), rate / sampleRate);
  return { left, right: channels === 2 ? resample(everyOther(samples, frames, channels, 1), rate / sampleRate) : left };
}

/** Optimized for Perry: only the read has an index worked out from the counter. */
function everyOther(samples: Int16Array, frames: number, channels: number, channel: number): Float32Array {
  const out = new Float32Array(frames);
  let at = channel;
  for (let i = 0; i < frames; i++) {
    out[i] = samples[at]! / 32768;
    at += channels;
  }
  return out;
}

function resample(from: Float32Array, step: number): Float32Array {
  if (step === 1) return from;
  const out = new Float32Array(Math.floor(from.length / step));
  for (let i = 0; i < out.length; i++) {
    const at = i * step;
    const index = Math.floor(at);
    const a = from[index]!;
    // A loop goes on with its first sample after the last one.
    const b = index + 1 < from.length ? from[index + 1]! : from[0]!;
    out[i] = a + (b - a) * (at - index);
  }
  return out;
}

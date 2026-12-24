import { WorldStore, defineTable, t } from '@periberri/core';
import { AUDIO_SAMPLE_RATE, HeadlessAudioSink } from '@periberri/hal';
import { describe, expect, it } from 'vitest';
import {
  AudioMixer,
  GLASS,
  STEEL,
  applyEarlyReflections,
  contactGain,
  createStereoBuffer,
  decodeWav,
  evaluateAdsr,
  friedlander,
  hertzContact,
  radiationGain,
  rectangularPlateModes,
  strike,
  syncVoiceToActors,
  synthesizeSfx,
  type AudioClip,
  type SfxRecipe,
} from './index.ts';

function makeSineClip(freqHz: number, seconds: number, amplitude = 0.5): AudioClip {
  const len = Math.round(seconds * AUDIO_SAMPLE_RATE);
  const left = new Float32Array(len);
  const right = new Float32Array(len);
  const omega = (2 * Math.PI * freqHz) / AUDIO_SAMPLE_RATE;
  for (let i = 0; i < len; i++) {
    const v = Math.sin(omega * i) * amplitude;
    left[i] = v;
    right[i] = v;
  }
  return { left, right, sampleRate: AUDIO_SAMPLE_RATE };
}

function rmsOf(buf: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i]! * buf[i]!;
  return Math.sqrt(sum / Math.max(1, buf.length));
}

describe('@periberri/audio', () => {
  it('synthesizes deterministic physical modal DSP + Friedlander blast + ADSR + early reflections', () => {
    expect(friedlander(-0.01, 0.01)).toBe(0);
    expect(friedlander(0, 0.01)).toBeCloseTo(1, 5);
    expect(friedlander(0.015, 0.01)).toBeLessThan(0); // negative rarefaction phase

    // Harder (shorter) contact excites high frequency modes more strongly than soft contact
    expect(contactGain(6000, 0.0001)).toBeGreaterThan(contactGain(6000, 0.002));
    expect(radiationGain(2000)).toBeGreaterThan(radiationGain(200));

    // ADSR stages
    const env = { attack: 0.05, decay: 0.1, sustain: 0.5, release: 0.1 };
    expect(evaluateAdsr(env, 0.025, 0.3)).toBeCloseTo(0.5, 5);
    expect(evaluateAdsr(env, 0.05, 0.3)).toBeCloseTo(1.0, 5);
    expect(evaluateAdsr(env, 0.2, 0.3)).toBeCloseTo(0.5, 5);
    expect(evaluateAdsr(env, 0.35, 0.3)).toBeCloseTo(0.25, 5);
    expect(evaluateAdsr(env, 0.45, 0.3)).toBe(0);

    const modes = rectangularPlateModes(0.3, 0.2, 0.004, GLASS, 0.11, 0.07, 0.004).slice(0, 12);
    const contact = hertzContact(0.02, 0.005, STEEL, GLASS, 3.0);
    expect(modes.length).toBeGreaterThan(0);
    expect(contact).toBeGreaterThan(0);

    const recipe: SfxRecipe = {
      duration: 0.12,
      seed: 0xc0ffee,
      layers: [
        { kind: 'modal', start: 0, modes, contact, gain: 0.8 },
        { kind: 'blast', start: 0, duration: 0.004, gain: 0.4 },
        {
          kind: 'noise',
          start: 0.002,
          duration: 0.06,
          cutoffHz: 3500,
          gain: 0.3,
          adsr: { attack: 0.002, decay: 0.02, sustain: 0.2, release: 0.02 },
        },
      ],
      reflections: [
        { delay: 0.02, gain: 0.35, order: 1, azimuth: 0.6 },
        { delay: 0.035, gain: 0.2, order: 2, azimuth: -0.7 },
      ],
      normalizePeak: 0.9,
    };

    const takeA = synthesizeSfx(recipe);
    const takeB = synthesizeSfx(recipe);
    expect(takeA.left).toEqual(takeB.left);
    expect(takeA.right).toEqual(takeB.right);
    expect(rmsOf(takeA.left)).toBeGreaterThan(0.01);

    // Direct early reflection delay check
    const dry = new Float32Array(Math.round(0.05 * AUDIO_SAMPLE_RATE));
    strike(dry, 0, [{ freq: 1000, decay: 0.004, amp: 1 }], 0.0002, 1);
    const stereo = createStereoBuffer(0.08);
    applyEarlyReflections(stereo, dry, 0, [{ delay: 0.03, gain: 0.5, order: 1, azimuth: 0.5 }]);
    // First 20ms must be silent before reflection arrives at 30ms
    expect(rmsOf(stereo.right.subarray(0, 800))).toBe(0);
    expect(rmsOf(stereo.right.subarray(1400, 2000))).toBeGreaterThan(0.001);
  });

  it('drives the mouths of the actors by their voices, whatever name is shown', () => {
    const sink = new HeadlessAudioSink();
    const mixer = new AudioMixer();
    mixer.attachSink(sink);
    const ActorTable = defineTable(
      'periberri.actors',
      { actorKey: t.str(''), displayName: t.str(''), mouthOpen: t.f32(0) },
      { lifetime: 'session' },
    );
    const store = new WorldStore();
    const actors = store.table(ActorTable);
    const alice = store.spawn();
    const bob = store.spawn();
    actors.insert(alice, { actorKey: 'alice', displayName: '？？？', mouthOpen: 0 });
    actors.insert(bob, { actorKey: 'bob', displayName: 'ボブ', mouthOpen: 0 });

    mixer.setSpeakerMuted('bob', true);
    mixer.playVoice('alice', makeSineClip(300, 0.2, 0.5));
    mixer.playVoice('bob', makeSineClip(300, 0.2, 0.5));
    for (let i = 0; i < 6; i++) sink.advance(1 / 60);
    expect(syncVoiceToActors(mixer, store)).toBe(1);
    expect(actors.get(alice)!.mouthOpen).toBeGreaterThan(0.2);
    expect(actors.get(bob)!.mouthOpen).toBe(0);

    for (let i = 0; i < 60; i++) sink.advance(1 / 60);
    syncVoiceToActors(mixer, store);
    expect(mixer.isVoicePlaying('alice')).toBe(false);
    expect(actors.get(alice)!.mouthOpen).toBe(0);
  });

  it('ends one-shot sounds after their length and loops only when stopped', () => {
    const sink = new HeadlessAudioSink();
    const mixer = new AudioMixer();
    mixer.attachSink(sink);
    const clip = makeSineClip(440, 0.1);
    let ended = 0;
    mixer.playBgs('rain', clip);
    mixer.placed.play(clip, { delaySec: 0.1, onEnd: () => ended++ });
    const loop = mixer.placed.play(clip, { loop: true, onEnd: () => ended++ });
    sink.advance(0.15);
    expect([ended, mixer.placed.count]).toEqual([0, 2]);
    sink.advance(0.1);
    expect([ended, mixer.placed.count]).toEqual([1, 1]);
    mixer.placed.stop(loop, 0.2);
    sink.advance(0.1);
    expect(ended).toBe(1);
    mixer.stopBgs('rain', 0.05);
    sink.advance(0.15);
    expect([ended, mixer.placed.count, mixer.getActiveBgsSlotCount()]).toEqual([2, 0, 0]);
  });
});

describe('decodeWav', () => {
  it('reads 16-bit samples past other chunks, and brings them to the rate of the mixer', () => {
    const samples = [0, 16384, -16384, 8192];
    const file = new DataView(new ArrayBuffer(12 + 24 + 10 + 8 + samples.length * 2));
    const text = (at: number, value: string): void => [...value].forEach((c, i) => file.setUint8(at + i, c.charCodeAt(0)));
    text(0, 'RIFF');
    text(8, 'WAVE');
    text(12, 'fmt ');
    file.setUint32(16, 16, true);
    file.setUint16(20, 1, true);
    file.setUint16(22, 1, true);
    file.setUint32(24, 24000, true);
    file.setUint16(34, 16, true);
    text(36, 'LIST');
    file.setUint32(40, 2, true);
    text(46, 'data');
    file.setUint32(50, samples.length * 2, true);
    samples.forEach((sample, i) => file.setInt16(54 + i * 2, sample, true));
    const { left, right } = decodeWav(new Uint8Array(file.buffer));
    expect(right).toBe(left);
    expect([...left]).toEqual([0, 0.25, 0.5, 0, -0.5, -0.125, 0.25, 0.125]);
  });
});

import { HeadlessAudioSink, type PlatformMixer } from '@periberri/hal';
import { describe, expect, it } from 'vitest';
import { AudioMixer, type AudioClip } from './index.ts';

const clipOf = (frames: number): AudioClip => {
  const samples = new Float32Array(frames).fill(0.5);
  return { left: samples, right: samples };
};

/** A sink whose platform mixes, and writes down what it is told. */
class PlatformSink extends HeadlessAudioSink {
  readonly calls: unknown[][] = [];
  readonly ended: number[] = [];
  level = 0;
  reportFrame = (_seconds: number): void => {};
  private clips = 0;
  private voices = 0;

  override startMixer(onFrame: (seconds: number) => void): PlatformMixer {
    this.reportFrame = onFrame;
    const note = (name: string) => (...args: unknown[]): void => void this.calls.push([name, ...args]);
    const play = (name: string) => (...args: unknown[]): number => {
      this.calls.push([name, ...args]);
      return ++this.voices;
    };
    return {
      addClip: () => {
        this.calls.push(['addClip']);
        return ++this.clips;
      },
      removeClip: note('removeClip'),
      setMasterGain: note('setMasterGain'),
      setBusGain: note('setBusGain'),
      speakerLevel: () => this.level,
      setRoom: note('setRoom'),
      setDistanceModel: note('setDistanceModel'),
      setListener: note('setListener'),
      playStream: play('playStream'),
      fadeStream: note('fadeStream'),
      playPlaced: play('playPlaced'),
      updatePlaced: note('updatePlaced'),
      stopPlaced: note('stopPlaced'),
      takeEnded: () => this.ended.shift() ?? 0,
    };
  }

  /** The calls of `name` since the last time, and forgets all of them. */
  take(name: string): unknown[][] {
    const found = this.calls.filter(([called]) => called === name).map(([, ...args]) => args);
    this.calls.length = 0;
    return found;
  }

  end(...voices: number[]): void {
    this.ended.push(...voices);
    this.reportFrame(0);
  }
}

describe('AudioMixer on a mixer of the platform', () => {
  it('starts what was asked for before there was a platform, with its volumes', () => {
    const mixer = new AudioMixer();
    mixer.setMasterVolume(0.5);
    mixer.setSpeakerMuted('aya', true);
    mixer.playBgm(clipOf(100));
    mixer.playBgm(clipOf(48000), { gain: 0.8, crossfadeSec: 1, loopStartSample: 24000 });
    mixer.placed.setListener([1, 2, 3], [0, 0, -1], [0, 1, 0]);
    const sink = new PlatformSink();
    mixer.attachSink(sink);

    expect(sink.calls).toContainEqual(['setMasterGain', 0.5]);
    expect(sink.calls).toContainEqual(['setBusGain', 4, 0]);
    expect(sink.calls).toContainEqual(['setListener', [1, 2, 3], [0, 0, -1], [0, 1, 0]]);
    expect(sink.calls).toContainEqual(['fadeStream', 1, 0.8, 1, false]);
    const [[, stream], ...others] = sink.take('playStream') as [unknown[], ...unknown[][]];
    expect(stream).toEqual({ bus: 0, gain: 0, pan: 0, loop: { startSec: 0.5, endSec: 1 }, offsetSec: 0, hall: null });
    expect(others).toEqual([]);
  });

  it('fades the music out while the next one fades in', () => {
    const mixer = new AudioMixer();
    const sink = new PlatformSink();
    mixer.attachSink(sink);
    mixer.playBgm(clipOf(100));
    sink.take('');
    mixer.playBgm(clipOf(100), { gain: 0.6, crossfadeSec: 2 });
    mixer.fadeBgm(0.3, 1);
    expect(sink.take('fadeStream')).toEqual([
      [1, 0, 2, true],
      [2, 0.6, 2, false],
      [2, 0.3, 1, false],
    ]);
  });

  it('forgets the streams that ended, and ends those that are replaced', () => {
    const mixer = new AudioMixer();
    const sink = new PlatformSink();
    mixer.attachSink(sink);
    mixer.playBgs('rain', clipOf(100));
    mixer.playVoice('aya', clipOf(100));
    sink.take('');
    mixer.playVoice('aya', clipOf(100));
    expect(sink.take('fadeStream')).toEqual([[2, 0, 0, true]]);
    sink.end(1, 2);
    expect(mixer.getActiveBgsSlotCount()).toBe(0);
    expect(mixer.isVoicePlaying('aya')).toBe(true);
    sink.end(3);
    expect(mixer.isVoicePlaying('aya')).toBe(false);
    mixer.playBgm(clipOf(100));
    sink.take('');
    mixer.fadeBgm(0.3, 2);
    expect(sink.take('fadeStream')).toEqual([[4, 0.3, 2, false]]);
  });

  it('moves, stops and ends placed sounds', () => {
    const mixer = new AudioMixer();
    const sink = new PlatformSink();
    mixer.attachSink(sink);
    let ended = 0;
    const voice = mixer.placed.play(clipOf(100), { at: [1, 0, 0], loop: true, onEnd: () => ended++ });
    voice.update({ at: [2, 0, 0], gain: 0.5, muffling: { cutoffHz: 900, gain: 0.4 } });
    expect(sink.take('updatePlaced')).toEqual([
      [1, { at: [2, 0, 0], gain: 0.5, rate: 1, reverbSend: 0, cutoffHz: 900, throughGain: 0.4 }],
    ]);
    mixer.placed.stop(voice, 0.2);
    expect(sink.take('stopPlaced')).toEqual([[1, 0.2]]);
    expect(mixer.placed.count).toBe(1);
    sink.end(1);
    expect([ended, mixer.placed.count, voice.playing]).toEqual([1, 0, false]);
  });

  it('sends a clip once, and lets go of the oldest once too much lies idle', () => {
    const mixer = new AudioMixer();
    const sink = new PlatformSink();
    mixer.attachSink(sink);
    const [first, second] = [clipOf(10 * 1024 * 1024), clipOf(10 * 1024 * 1024)];
    mixer.playSe(first);
    mixer.playSe(first);
    expect(sink.take('addClip')).toHaveLength(1);
    mixer.playSe(second);
    sink.end(1);
    sink.end(3);
    expect(sink.take('removeClip')).toEqual([]);
    sink.end(2);
    expect(sink.take('removeClip')).toEqual([[1]]);
  });

  it('opens a mouth as wide as the voice is loud', () => {
    const mixer = new AudioMixer();
    const sink = new PlatformSink();
    mixer.attachSink(sink);
    mixer.envelopeAttackSec = 0;
    mixer.playVoice('aya', clipOf(100));
    sink.level = 0.25;
    sink.reportFrame(0.016);
    expect(mixer.getSpeakerEnvelope('aya')).toBeCloseTo(0.8, 2);
  });
});

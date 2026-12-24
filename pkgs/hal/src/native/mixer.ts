import type { ClipSamples, PlacedSoundStart, PlacedSoundState, PlatformMixer, StreamStart } from '../index.ts';
import { toUint8 } from './bytes.ts';
import type { NativeAudioBindings } from './index.ts';

const NO_SAMPLES = new Uint8Array(0);

/** Hands the sounds of a game to the mixer in `native/periberri-audio`. `mixer_abi.rs` reads the values in the order written here. */
export class NativeMixer implements PlatformMixer {
  private readonly ffi: NativeAudioBindings;
  private readonly modelValues = new Float64Array(4);
  private readonly earValues = new Float64Array(9);
  private readonly streamValues = new Float64Array(10);
  private readonly placedValues = new Float64Array(15);

  constructor(ffi: NativeAudioBindings) {
    this.ffi = ffi;
  }

  addClip({ left, right }: ClipSamples, sampleRate: number): number {
    return this.ffi.periberri_audio_mixer_add_clip(toUint8(left), left === right ? NO_SAMPLES : toUint8(right), sampleRate);
  }

  removeClip(clip: number): void {
    this.ffi.periberri_audio_mixer_remove_clip(clip);
  }

  setMasterGain(gain: number): void {
    this.ffi.periberri_audio_mixer_set_master_gain(gain);
  }

  setBusGain(bus: number, gain: number): void {
    this.ffi.periberri_audio_mixer_set_bus_gain(bus, gain);
  }

  speakerLevel(bus: number): number {
    return this.ffi.periberri_audio_mixer_speaker_level(bus);
  }

  setRoom(clip: number): void {
    this.ffi.periberri_audio_mixer_set_room(clip);
  }

  setDistanceModel(refDistance: number, rolloff: number, maxDistance: number, nearDistance: number): void {
    const values = this.modelValues;
    values[0] = refDistance;
    values[1] = rolloff;
    values[2] = maxDistance;
    values[3] = nearDistance;
    this.ffi.periberri_audio_mixer_set_distance_model(toUint8(values));
  }

  setListener(position: readonly number[], forward: readonly number[], up: readonly number[]): void {
    const values = this.earValues;
    for (let i = 0; i < 3; i++) {
      values[i] = position[i]!;
      values[i + 3] = forward[i]!;
      values[i + 6] = up[i]!;
    }
    this.ffi.periberri_audio_mixer_set_ears(toUint8(values));
  }

  playStream(clip: number, { bus, gain, pan, loop, offsetSec, hall }: StreamStart): number {
    const values = this.streamValues;
    values[0] = bus;
    values[1] = gain;
    values[2] = pan;
    values[3] = loop ? 1 : 0;
    values[4] = loop?.startSec ?? 0;
    values[5] = loop?.endSec ?? 0;
    values[6] = offsetSec;
    values[7] = hall?.impulse ?? 0;
    values[8] = hall?.dry ?? 0;
    values[9] = hall?.wet ?? 0;
    return this.ffi.periberri_audio_mixer_play_stream(clip, toUint8(values));
  }

  fadeStream(voice: number, gain: number, seconds: number, stops: boolean): void {
    this.ffi.periberri_audio_mixer_fade_stream(voice, gain, seconds, stops ? 1 : 0);
  }

  playPlaced(clip: number, sound: PlacedSoundStart): number {
    const values = this.placedValues;
    this.writeState(sound);
    const { loop } = sound;
    values[9] = loop ? 1 : 0;
    values[10] = loop?.startSec ?? 0;
    values[11] = loop?.endSec ?? 0;
    values[12] = sound.delaySec;
    values[13] = sound.fadeInSec;
    values[14] = sound.echoDetour ?? -1;
    return this.ffi.periberri_audio_mixer_play_placed(clip, toUint8(values));
  }

  updatePlaced(voice: number, sound: PlacedSoundState): void {
    this.writeState(sound);
    this.ffi.periberri_audio_mixer_update_placed(voice, toUint8(this.placedValues));
  }

  private writeState({ at, gain, rate, reverbSend, cutoffHz, throughGain }: PlacedSoundState): void {
    const values = this.placedValues;
    values[0] = at ? 1 : 0;
    values[1] = at?.[0] ?? 0;
    values[2] = at?.[1] ?? 0;
    values[3] = at?.[2] ?? 0;
    values[4] = gain;
    values[5] = rate;
    values[6] = reverbSend;
    values[7] = cutoffHz;
    values[8] = throughGain;
  }

  stopPlaced(voice: number, seconds: number): void {
    this.ffi.periberri_audio_mixer_stop_placed(voice, seconds);
  }

  takeEnded(): number {
    return this.ffi.periberri_audio_mixer_take_ended();
  }
}

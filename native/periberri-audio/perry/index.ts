/**
 * The sound functions of `NativeFfiBindings` backed by this crate. Perry links the functions declared here from
 * `perry/` as listed in `package.json`; the file only works in a Perry build.
 */

import type { NativeAudioBindings } from '@periberri/hal/native';

declare function periberri_audio_decode(file: Uint8Array, sampleRate: number): number;
declare function periberri_audio_decoded_frames(handle: number): number;
declare function periberri_audio_take_decoded(handle: number, out: Uint8Array): void;
declare function periberri_audio_mixer_open(sampleRate: number): number;
declare function periberri_audio_mixer_close(): void;
declare function periberri_audio_mixer_check_output(): void;
declare function periberri_audio_mixer_add_clip(left: Uint8Array, right: Uint8Array, sampleRate: number): number;
declare function periberri_audio_mixer_remove_clip(clip: number): void;
declare function periberri_audio_mixer_set_master_gain(gain: number): void;
declare function periberri_audio_mixer_set_bus_gain(bus: number, gain: number): void;
declare function periberri_audio_mixer_speaker_level(bus: number): number;
declare function periberri_audio_mixer_set_room(clip: number): void;
declare function periberri_audio_mixer_set_distance_model(values: Uint8Array): void;
declare function periberri_audio_mixer_set_ears(values: Uint8Array): void;
declare function periberri_audio_mixer_play_stream(clip: number, values: Uint8Array): number;
declare function periberri_audio_mixer_fade_stream(voice: number, gain: number, seconds: number, stops: number): void;
declare function periberri_audio_mixer_play_placed(clip: number, values: Uint8Array): number;
declare function periberri_audio_mixer_update_placed(voice: number, values: Uint8Array): void;
declare function periberri_audio_mixer_stop_placed(voice: number, seconds: number): void;
declare function periberri_audio_mixer_take_ended(): number;

// Perry links a declared function only at a direct call site, so each one is wrapped.
export const periberriAudioBindings: NativeAudioBindings = {
  periberri_audio_decode: (file, sampleRate) => periberri_audio_decode(file, sampleRate),
  periberri_audio_decoded_frames: (handle) => periberri_audio_decoded_frames(handle),
  periberri_audio_take_decoded: (handle, out) => periberri_audio_take_decoded(handle, out),
  periberri_audio_mixer_open: (sampleRate) => periberri_audio_mixer_open(sampleRate),
  periberri_audio_mixer_close: () => periberri_audio_mixer_close(),
  periberri_audio_mixer_check_output: () => periberri_audio_mixer_check_output(),
  periberri_audio_mixer_add_clip: (left, right, sampleRate) => periberri_audio_mixer_add_clip(left, right, sampleRate),
  periberri_audio_mixer_remove_clip: (clip) => periberri_audio_mixer_remove_clip(clip),
  periberri_audio_mixer_set_master_gain: (gain) => periberri_audio_mixer_set_master_gain(gain),
  periberri_audio_mixer_set_bus_gain: (bus, gain) => periberri_audio_mixer_set_bus_gain(bus, gain),
  periberri_audio_mixer_speaker_level: (bus) => periberri_audio_mixer_speaker_level(bus),
  periberri_audio_mixer_set_room: (clip) => periberri_audio_mixer_set_room(clip),
  periberri_audio_mixer_set_distance_model: (values) => periberri_audio_mixer_set_distance_model(values),
  periberri_audio_mixer_set_ears: (values) => periberri_audio_mixer_set_ears(values),
  periberri_audio_mixer_play_stream: (clip, values) => periberri_audio_mixer_play_stream(clip, values),
  periberri_audio_mixer_fade_stream: (voice, gain, seconds, stops) => periberri_audio_mixer_fade_stream(voice, gain, seconds, stops),
  periberri_audio_mixer_play_placed: (clip, values) => periberri_audio_mixer_play_placed(clip, values),
  periberri_audio_mixer_update_placed: (voice, values) => periberri_audio_mixer_update_placed(voice, values),
  periberri_audio_mixer_stop_placed: (voice, seconds) => periberri_audio_mixer_stop_placed(voice, seconds),
  periberri_audio_mixer_take_ended: () => periberri_audio_mixer_take_ended(),
};

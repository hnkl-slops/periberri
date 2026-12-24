/**
 * The sounds of a game:
 *   Master -> { BGM, BGS (multi-loop ambience with crossfade), SE, Voice -> SpeakerBus[actorId] }
 *
 * This class keeps track of what plays, and the mixer of the platform makes the sound.
 */

import { clamp, type TableDef, type TableStorage, type WorldStore } from '@periberri/core';
import { AUDIO_SAMPLE_RATE, type AudioSink } from '@periberri/hal';
import type { StereoBuffer } from './dsp.ts';
import { PlatformSounds } from './platformSounds.ts';
import { PlacedVoices } from './spatial.ts';

export type AudioBusName = 'bgm' | 'bgs' | 'se' | 'voice';

export interface AudioClip {
  readonly left: Float32Array;
  readonly right: Float32Array;
  readonly sampleRate?: number;
  readonly loopStartSample?: number;
  readonly loopEndSample?: number;
}

export interface BgmPlayOptions {
  readonly gain?: number;
  readonly loop?: boolean;
  readonly loopStartSample?: number;
  readonly loopEndSample?: number;
  /** Fades out what plays so far over this long, and fades in over as long unless `fadeInSec` says otherwise. */
  readonly crossfadeSec?: number;
  readonly fadeInSec?: number;
  /** Plays the music in a hall: `dry` of it straight, and `wet` as it rings with `impulse`. */
  readonly hall?: { readonly impulse: AudioClip; readonly dry: number; readonly wet: number };
}

export interface BgsPlayOptions {
  readonly gain?: number;
  readonly loop?: boolean;
  readonly loopStartSample?: number;
  readonly loopEndSample?: number;
  readonly crossfadeSec?: number;
  readonly fadeInSec?: number;
}

export interface SePlayOptions {
  readonly gain?: number;
  /** Stereo pan in `[-1 (left) .. 0 (center) .. +1 (right)]`. */
  readonly pan?: number;
}

export interface VoicePlayOptions {
  readonly gain?: number;
  readonly interruptPrevious?: boolean;
}

interface ActiveStream {
  readonly clip: AudioClip;
  readonly bus: number;
  /** The level that it plays at, or fades to. */
  gain: number;
  readonly pan: number;
  readonly fadeInSec: number;
  /** In samples. */
  readonly loop: { readonly start: number; readonly end: number } | null;
  readonly hall: BgmPlayOptions['hall'];
  /** Its number in the mixer of the platform. */
  platformVoice: number;
  /** Whether it fades out, and ends then. */
  isEnding: boolean;
}

interface SpeakerBusState {
  /** Its number among the buses of the platform. */
  readonly bus: number;
  volume: number;
  muted: boolean;
  envelope: number;
  readonly voices: ActiveStream[];
}

interface BusControl {
  volume: number;
  muted: boolean;
}

/** The numbers of the buses for the mixer of the platform. The speakers follow from `FIRST_SPEAKER_BUS` on. */
const PLATFORM_BUSES: Readonly<Record<AudioBusName, number>> = { bgm: 0, bgs: 1, se: 2, voice: 3 };
const FIRST_SPEAKER_BUS = 4;

interface StreamOptions extends BgmPlayOptions, SePlayOptions {}

function makeStream(clip: AudioClip, bus: number, loops: boolean, options: StreamOptions = {}): ActiveStream {
  const length = Math.min(clip.left.length, clip.right.length);
  const start = clamp(options.loopStartSample ?? clip.loopStartSample ?? 0, 0, Math.max(0, length - 1));
  const end = clamp(options.loopEndSample ?? clip.loopEndSample ?? length, start + 1, Math.max(1, length));
  return {
    clip,
    bus,
    gain: Math.max(0, options.gain ?? 1),
    pan: clamp(options.pan ?? 0, -1, 1),
    fadeInSec: Math.max(0, options.fadeInSec ?? 0),
    loop: loops ? { start, end } : null,
    hall: options.hall,
    platformVoice: 0,
    isEnding: false,
  };
}

export class AudioMixer {
  readonly sampleRate: number;
  /** Effects with a place in the world. They play on the `se` bus. */
  readonly placed: PlacedVoices;

  private masterVolume = 1;
  private masterMuted = false;
  private readonly buses: Record<AudioBusName, BusControl> = {
    bgm: { volume: 1, muted: false },
    bgs: { volume: 1, muted: false },
    se: { volume: 1, muted: false },
    voice: { volume: 1, muted: false },
  };

  private readonly bgmStreams: ActiveStream[] = [];
  private readonly bgsSlots = new Map<string, ActiveStream[]>();
  private readonly seStreams: ActiveStream[] = [];
  private readonly speakerBuses = new Map<string, SpeakerBusState>();
  private roomImpulse: AudioClip | null = null;
  private platform: PlatformSounds | null = null;

  /** Envelope follower smoothing constants (attack/release in seconds). */
  envelopeAttackSec = 0.015;
  envelopeReleaseSec = 0.08;
  /** RMS gain multiplier mapping typical speech RMS (~0.25) cleanly onto `[0..1]`. */
  envelopeSensitivity = 3.2;

  /** `sampleRate` is the one of the clips. */
  constructor(sampleRate = AUDIO_SAMPLE_RATE) {
    this.sampleRate = sampleRate;
    this.placed = new PlacedVoices(sampleRate);
  }

  /** The room the placed sounds ring in, as the impulse response taken there, or `null` for none. */
  setRoomReverb(impulse: AudioClip | null): void {
    this.roomImpulse = impulse;
    if (this.platform) this.platform.mixer.setRoom(impulse ? this.platform.impulseNumber(impulse) : 0);
  }

  /** Plays on `sink` from now on. What was started before begins then. */
  attachSink(sink: AudioSink): void {
    const mixer = sink.startMixer((seconds) => this.follow(seconds));
    if (!mixer) return;
    const platform = new PlatformSounds(mixer, this.sampleRate);
    this.platform = platform;
    this.sendMasterGain();
    for (const bus of Object.keys(PLATFORM_BUSES) as AudioBusName[]) this.sendBusGain(bus);
    for (const speaker of this.speakerBuses.values()) this.sendSpeakerGain(speaker);
    this.setRoomReverb(this.roomImpulse);
    const waiting = [this.bgmStreams, ...this.bgsSlots.values(), this.seStreams];
    for (const { voices } of this.speakerBuses.values()) waiting.push(voices);
    for (const stream of waiting.flat()) this.start(stream);
    this.placed.attach(platform);
  }

  /** Has the platform play a stream that is in its list. Without a platform it waits for one. */
  private start(stream: ActiveStream): void {
    const { platform, sampleRate } = this;
    if (!platform) return;
    const { clip, bus, gain, pan, fadeInSec, loop, hall } = stream;
    stream.platformVoice = platform.playStream(
      clip,
      {
        bus,
        gain: fadeInSec > 0 ? 0 : gain,
        pan,
        loop: loop && { startSec: loop.start / sampleRate, endSec: loop.end / sampleRate },
        offsetSec: 0,
        hall: hall ? { impulse: platform.impulseNumber(hall.impulse), dry: hall.dry, wet: hall.wet } : null,
      },
      () => this.forget(stream),
    );
    if (fadeInSec > 0) platform.mixer.fadeStream(stream.platformVoice, gain, fadeInSec, false);
  }

  /** Takes a stream that ended out of the list it is in. */
  private forget(stream: ActiveStream): void {
    const removeFrom = (streams: ActiveStream[]): boolean => {
      const index = streams.indexOf(stream);
      if (index >= 0) streams.splice(index, 1);
      return index >= 0;
    };
    if (removeFrom(this.bgmStreams) || removeFrom(this.seStreams)) return;
    for (const [slotId, streams] of this.bgsSlots) {
      if (!removeFrom(streams)) continue;
      if (streams.length === 0) this.bgsSlots.delete(slotId);
      return;
    }
    for (const speaker of this.speakerBuses.values()) if (removeFrom(speaker.voices)) return;
  }

  /** Called once a frame with the seconds since the last one. */
  private follow(seconds: number): void {
    const { platform } = this;
    if (!platform) return;
    platform.reportEnded();
    this.placed.dropEnded();
    for (const speaker of this.speakerBuses.values()) {
      if (speaker.voices.length === 0 && speaker.envelope === 0) continue;
      this.followEnvelope(speaker, platform.mixer.speakerLevel(speaker.bus), seconds);
    }
  }

  /** Has the envelope of a speaker follow how loud it has been over the last `seconds`. */
  private followEnvelope(speaker: SpeakerBusState, rms: number, seconds: number): void {
    const target = speaker.muted || speaker.volume <= 0 ? 0 : clamp(rms * this.envelopeSensitivity, 0, 1);
    const pace = target > speaker.envelope ? this.envelopeAttackSec : this.envelopeReleaseSec;
    speaker.envelope += (target - speaker.envelope) * (1 - Math.exp(-seconds / Math.max(1e-4, pace)));
    if (speaker.envelope < 1e-4 && target === 0) speaker.envelope = 0;
  }

  private sendMasterGain(): void {
    this.platform?.mixer.setMasterGain(this.masterMuted ? 0 : this.masterVolume);
  }

  private sendBusGain(bus: AudioBusName): void {
    const { volume, muted } = this.buses[bus];
    this.platform?.mixer.setBusGain(PLATFORM_BUSES[bus], muted ? 0 : volume);
  }

  private sendSpeakerGain({ bus, volume, muted }: SpeakerBusState): void {
    this.platform?.mixer.setBusGain(bus, muted ? 0 : volume);
  }

  /** Fades streams out and ends them. Those that are over at once leave `streams`. */
  private end(streams: ActiveStream[], seconds: number): void {
    for (const stream of streams) {
      stream.isEnding = true;
      this.platform?.mixer.fadeStream(stream.platformVoice, 0, seconds, true);
    }
    if (seconds <= 0 || !this.platform) streams.length = 0;
  }

  setMasterVolume(vol: number): void {
    this.masterVolume = clamp(vol, 0, 2);
    this.sendMasterGain();
  }

  getMasterVolume(): number {
    return this.masterVolume;
  }

  setMasterMuted(muted: boolean): void {
    this.masterMuted = muted;
    this.sendMasterGain();
  }

  setBusVolume(bus: AudioBusName, vol: number): void {
    this.buses[bus].volume = clamp(vol, 0, 2);
    this.sendBusGain(bus);
  }

  getBusVolume(bus: AudioBusName): number {
    return this.buses[bus].volume;
  }

  setBusMuted(bus: AudioBusName, muted: boolean): void {
    this.buses[bus].muted = muted;
    this.sendBusGain(bus);
  }

  private getOrCreateSpeaker(actorId: string): SpeakerBusState {
    let bus = this.speakerBuses.get(actorId);
    if (!bus) {
      bus = { bus: FIRST_SPEAKER_BUS + this.speakerBuses.size, volume: 1, muted: false, envelope: 0, voices: [] };
      this.speakerBuses.set(actorId, bus);
    }
    return bus;
  }

  setSpeakerVolume(actorId: string, volume: number): void {
    const speaker = this.getOrCreateSpeaker(actorId);
    speaker.volume = clamp(volume, 0, 2);
    this.sendSpeakerGain(speaker);
  }

  getSpeakerVolume(actorId: string): number {
    return this.speakerBuses.get(actorId)?.volume ?? 1;
  }

  setSpeakerMuted(actorId: string, muted: boolean): void {
    const speaker = this.getOrCreateSpeaker(actorId);
    speaker.muted = muted;
    this.sendSpeakerGain(speaker);
  }

  isSpeakerMuted(actorId: string): boolean {
    return this.speakerBuses.get(actorId)?.muted ?? false;
  }

  /** Returns the current smoothed RMS lip-sync envelope (`0..1`) for `actorId`. */
  getSpeakerEnvelope(actorId: string): number {
    return this.speakerBuses.get(actorId)?.envelope ?? 0;
  }

  listSpeakerIds(): readonly string[] {
    return Array.from(this.speakerBuses.keys());
  }

  playBgm(clip: AudioClip | StereoBuffer, options: BgmPlayOptions = {}): void {
    const { loop = true, crossfadeSec = 0, fadeInSec = crossfadeSec } = options;
    this.end(this.bgmStreams, crossfadeSec);
    const stream = makeStream(clip, PLATFORM_BUSES.bgm, loop, { ...options, fadeInSec });
    this.bgmStreams.push(stream);
    this.start(stream);
  }

  /** Brings the music that plays, and is not fading out, to `gain`. */
  fadeBgm(gain: number, durationSec: number): void {
    for (const stream of this.bgmStreams) {
      if (stream.isEnding) continue;
      stream.gain = gain;
      this.platform?.mixer.fadeStream(stream.platformVoice, gain, durationSec, false);
    }
  }

  stopBgm(fadeOutSec = 0): void {
    this.end(this.bgmStreams, fadeOutSec);
  }

  /** Plays or crossfades an independent named BGS loop slot (e.g. `'rain'`, `'crowd'`). */
  playBgs(slotId: string, clip: AudioClip | StereoBuffer, options: BgsPlayOptions = {}): void {
    const streams = this.bgsSlots.get(slotId) ?? [];
    this.bgsSlots.set(slotId, streams);
    const { loop = true, crossfadeSec = 0 } = options;
    this.end(streams, crossfadeSec);
    const fadeInSec = crossfadeSec > 0 ? crossfadeSec : options.fadeInSec;
    const stream = makeStream(clip, PLATFORM_BUSES.bgs, loop, { ...options, fadeInSec });
    streams.push(stream);
    this.start(stream);
  }

  stopBgs(slotId: string, fadeOutSec = 0): void {
    const streams = this.bgsSlots.get(slotId);
    if (!streams) return;
    this.end(streams, fadeOutSec);
    if (streams.length === 0) this.bgsSlots.delete(slotId);
  }

  getActiveBgsSlotCount(): number {
    return this.bgsSlots.size;
  }

  playSe(clip: AudioClip | StereoBuffer, options?: SePlayOptions): void {
    const stream = makeStream(clip, PLATFORM_BUSES.se, false, options);
    this.seStreams.push(stream);
    this.start(stream);
  }

  playVoice(actorId: string, clip: AudioClip | StereoBuffer, options: VoicePlayOptions = {}): void {
    const speaker = this.getOrCreateSpeaker(actorId);
    if (options.interruptPrevious !== false) this.end(speaker.voices, 0);
    const stream = makeStream(clip, speaker.bus, false, { gain: options.gain });
    speaker.voices.push(stream);
    this.start(stream);
  }

  stopVoice(actorId: string): void {
    const speaker = this.speakerBuses.get(actorId);
    if (speaker) this.end(speaker.voices, 0);
  }

  isVoicePlaying(actorId: string): boolean {
    const speaker = this.speakerBuses.get(actorId);
    return speaker !== undefined && speaker.voices.length > 0;
  }
}

// ---------------------------------------------------------------------------
// Automatic Lip-Sync Synchronization (`AudioMixer` -> `WorldStore` ActorTable)
// ---------------------------------------------------------------------------

export interface ActorLipSyncTableLike {
  readonly columns: {
    readonly actorKey: string[];
    readonly mouthOpen: Float32Array;
  };
  readonly count: number;
  markChanged(): void;
}

/**
 * Synchronizes every speaker's real-time RMS voice envelope from `AudioMixer` directly into
 * `WorldStore`'s `ActorTable` `mouthOpen` column (matching by internal `actorKey`, so lip-sync
 * works accurately even when a line's display name is overridden to `"？？？"`).
 *
 * Returns the number of actor rows updated.
 */
export function syncVoiceToActors(
  mixer: AudioMixer,
  store: WorldStore,
  actorTableDef?: TableDef<any>,
): number {
  let table: TableStorage<any> | undefined;
  if (actorTableDef) {
    if (!store.hasTable(actorTableDef)) return 0;
    table = store.table(actorTableDef);
  } else {
    const tables = store.listTables();
    for (let i = 0; i < tables.length; i++) {
      const candidate = tables[i]!;
      const cols = candidate.columns as Record<string, unknown>;
      if (
        candidate.def.name === 'periberri.actors' ||
        (Array.isArray(cols['actorKey']) && cols['mouthOpen'] instanceof Float32Array)
      ) {
        table = candidate;
        break;
      }
    }
  }

  if (!table || table.count === 0) return 0;
  const cols = table.columns as unknown as ActorLipSyncTableLike['columns'];
  if (!Array.isArray(cols.actorKey) || !(cols.mouthOpen instanceof Float32Array)) {
    return 0;
  }

  let updated = 0;
  for (let row = 0; row < table.count; row++) {
    const actorKey = cols.actorKey[row]!;
    const env = mixer.getSpeakerEnvelope(actorKey);
    if (cols.mouthOpen[row] !== env) {
      cols.mouthOpen[row] = env;
      updated += 1;
    }
  }

  if (updated > 0) {
    table.markChanged();
  }
  return updated;
}

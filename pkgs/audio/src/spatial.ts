/** Sounds with a place in the world, heard by a listener who moves and turns. */

import type { PlacedSoundState } from '@periberri/hal';
import type { AudioClip } from './mixer.ts';
import type { PlatformSounds } from './platformSounds.ts';

export type Vec3Like = readonly [number, number, number];

/** A solid between the sound and the ears, which lets through `gain` of the level and little above `cutoffHz`. */
export interface Muffling {
  readonly cutoffHz: number;
  readonly gain: number;
}

export interface PlacedSound {
  /** Where the sound is. Without it, or within `nearDistance` of the ears, it plays centred. */
  readonly at?: Vec3Like;
  readonly gain?: number;
  /** How many times faster than recorded it plays, which raises its pitch too. */
  readonly rate?: number;
  /** Share of the sound that rings in the room, on top of what is heard directly. Not muffled. */
  readonly reverbSend?: number;
  readonly muffling?: Muffling | null;
}

export interface PlacedPlayOptions extends PlacedSound {
  readonly loop?: boolean;
  /** Seconds before it is heard, such as the time it travels. */
  readonly delaySec?: number;
  /**
   * Plays an echo, which has travelled this many metres beyond the distance of `at`. Air takes more of its highs, and
   * it goes to the ears by level alone, which takes less time and is enough for something heard along with its source.
   */
  readonly echoDetour?: number;
  readonly fadeInSec?: number;
  readonly onEnd?: () => void;
}

/** How the level falls with the distance: full up to `refDistance`, then by `(distance / refDistance) ** -rolloff`. */
export interface DistanceModel {
  readonly refDistance: number;
  readonly rolloff: number;
  readonly maxDistance: number;
  readonly nearDistance: number;
}

/** A wall this high up lets everything through. */
const OPEN_HZ = 20000;

/** A sound that is playing. */
export class PlacedVoice {
  /** Whether it still plays or waits to. */
  playing = true;
  private readonly clip: AudioClip;
  private readonly options: PlacedPlayOptions;
  private state: PlacedSoundState;
  /** Where it plays, and its number there. */
  private platform: PlatformSounds | null = null;
  private platformVoice = 0;

  constructor(clip: AudioClip, options: PlacedPlayOptions) {
    this.clip = clip;
    this.options = options;
    this.state = {
      at: options.at,
      gain: options.gain ?? 1,
      rate: options.rate ?? 1,
      reverbSend: options.reverbSend ?? 0,
      cutoffHz: options.muffling?.cutoffHz ?? OPEN_HZ,
      throughGain: options.muffling?.gain ?? 1,
    };
  }

  /** Moves the sound and changes how it plays, gliding there. What is left out stays, besides `at`, without which it is centred. */
  update({ at, gain, rate, reverbSend, muffling }: PlacedSound): void {
    const { state } = this;
    this.state = {
      at,
      gain: gain ?? state.gain,
      rate: rate ?? state.rate,
      reverbSend: reverbSend ?? state.reverbSend,
      cutoffHz: muffling === undefined ? state.cutoffHz : (muffling?.cutoffHz ?? OPEN_HZ),
      throughGain: muffling === undefined ? state.throughGain : (muffling?.gain ?? 1),
    };
    this.platform?.mixer.updatePlaced(this.platformVoice, this.state);
  }

  /** @internal Starts to play. */
  playOn(platform: PlatformSounds, sampleRate: number): void {
    const { clip, options } = this;
    this.platform = platform;
    this.platformVoice = platform.playPlaced(
      clip,
      {
        ...this.state,
        loop: options.loop
          ? {
              startSec: (clip.loopStartSample ?? 0) / sampleRate,
              endSec: (clip.loopEndSample ?? clip.left.length) / sampleRate,
            }
          : null,
        delaySec: options.delaySec ?? 0,
        fadeInSec: options.fadeInSec ?? 0,
        echoDetour: options.echoDetour,
      },
      () => this.end(),
    );
  }

  /** @internal */
  stop(fadeSec: number): void {
    if (this.platform) this.platform.mixer.stopPlaced(this.platformVoice, fadeSec);
    else this.end();
  }

  private end(): void {
    if (!this.playing) return;
    this.playing = false;
    this.options.onEnd?.();
  }
}

export class PlacedVoices {
  private readonly sampleRate: number;
  private model: DistanceModel = { refDistance: 1, rolloff: 1, maxDistance: 10000, nearDistance: 0 };
  private listener: readonly [position: Vec3Like, forward: Vec3Like, up: Vec3Like] = [
    [0, 0, 0],
    [0, 0, -1],
    [0, 1, 0],
  ];
  private voices: PlacedVoice[] = [];
  private platform: PlatformSounds | null = null;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
  }

  /** @internal Plays on `platform` from now on, starting with what waits for it. */
  attach(platform: PlatformSounds): void {
    this.platform = platform;
    this.setDistanceModel(this.model);
    this.setListener(...this.listener);
    for (const voice of [...this.voices]) voice.playOn(platform, this.sampleRate);
    this.dropEnded();
  }

  setDistanceModel(model: DistanceModel): void {
    this.model = model;
    this.platform?.mixer.setDistanceModel(model.refDistance, model.rolloff, model.maxDistance, model.nearDistance);
  }

  /** Puts the ears at `position`, looking along `forward` with `up` above them. Both are unit vectors. */
  setListener(position: Vec3Like, forward: Vec3Like, up: Vec3Like): void {
    this.listener = [position, forward, up];
    this.platform?.mixer.setListener(position, forward, up);
  }

  play(clip: AudioClip, options: PlacedPlayOptions = {}): PlacedVoice {
    const voice = new PlacedVoice(clip, options);
    if (clip.left.length === 0) {
      voice.playing = false;
      return voice;
    }
    if (this.platform) voice.playOn(this.platform, this.sampleRate);
    if (voice.playing) this.voices.push(voice);
    return voice;
  }

  /** How many sounds play, echoes and those yet to be heard among them. */
  get count(): number {
    return this.voices.length;
  }

  /** Fades `voice` out and ends it. */
  stop(voice: PlacedVoice, fadeSec = 0): void {
    voice.stop(fadeSec);
    this.dropEnded();
  }

  /** @internal Forgets the voices that ended. */
  dropEnded(): void {
    if (this.voices.some((voice) => !voice.playing)) this.voices = this.voices.filter((voice) => voice.playing);
  }
}

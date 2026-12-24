/** The sound output of a platform, which mixes the sounds of the game by itself, and one without speakers for tests. */

export const AUDIO_SAMPLE_RATE = 48000;

/** A sound file as samples, at `AUDIO_SAMPLE_RATE`. A file of one channel has the same samples on both sides. */
export interface DecodedAudio {
  readonly left: Float32Array;
  readonly right: Float32Array;
}

export interface ClipSamples {
  readonly left: Float32Array;
  readonly right: Float32Array;
}

/** Where a sound goes round, in seconds. */
export interface SoundLoop {
  readonly startSec: number;
  readonly endSec: number;
}

/** A piece of music, an ambience, a voice or an effect without a place. */
export interface StreamStart {
  readonly bus: number;
  readonly gain: number;
  /** From -1 on the left to 1 on the right. */
  readonly pan: number;
  readonly loop: SoundLoop | null;
  /** Where in the clip it starts. */
  readonly offsetSec: number;
  /** `impulse` is the clip with the impulse response. */
  readonly hall: { readonly impulse: number; readonly dry: number; readonly wet: number } | null;
}

/** What can change about a sound in the world while it plays. */
export interface PlacedSoundState {
  /** Without it, the sound is centred. */
  readonly at: readonly [number, number, number] | undefined;
  readonly gain: number;
  readonly rate: number;
  readonly reverbSend: number;
  /** What a wall in between lets through. */
  readonly cutoffHz: number;
  readonly throughGain: number;
}

export interface PlacedSoundStart extends PlacedSoundState {
  readonly loop: SoundLoop | null;
  readonly delaySec: number;
  readonly fadeInSec: number;
  /** For an echo, the metres that it travelled beyond the distance to `at`. */
  readonly echoDetour: number | undefined;
}

/**
 * Mixes the sounds of the game on a thread of its own. `AudioMixer` of `@periberri/audio` hands them to it.
 *
 * Clips and voices are numbered from 1, and 0 is none. The buses are the music, the ambience, the effects and the voices,
 * from 0 to 3. Every number from 4 on is a speaker, whose bus goes into the one of the voices.
 */
export interface PlatformMixer {
  addClip(samples: ClipSamples, sampleRate: number): number;
  /** Lets go of a clip. What plays of it goes on. */
  removeClip(clip: number): void;
  setMasterGain(gain: number): void;
  setBusGain(bus: number, gain: number): void;
  /** How loud a speaker is right now before the gain of its bus, as the root of the mean square. */
  speakerLevel(bus: number): number;
  /** Has the placed sounds ring with the impulse response in `clip`. */
  setRoom(clip: number): void;
  setDistanceModel(refDistance: number, rolloff: number, maxDistance: number, nearDistance: number): void;
  setListener(position: readonly number[], forward: readonly number[], up: readonly number[]): void;
  /** Returns the number of the voice, or 0 if it does not play. */
  playStream(clip: number, stream: StreamStart): number;
  /** Brings a stream to `gain`, and ends it there if `stops`. */
  fadeStream(voice: number, gain: number, seconds: number, stops: boolean): void;
  /** Returns the number of the voice, or 0 if it does not play. */
  playPlaced(clip: number, sound: PlacedSoundStart): number;
  updatePlaced(voice: number, sound: PlacedSoundState): void;
  stopPlaced(voice: number, seconds: number): void;
  /** The number of a voice that ended since the last call, and 0 once there is none. */
  takeEnded(): number;
}

export interface AudioSink {
  /** Whether sound is played. A browser starts only once the player has clicked or pressed a key. */
  readonly running: boolean;

  /**
   * Opens the output and its mixer, and calls `onFrame` once a frame with the seconds since the last one. Returns `null`
   * when there can be no sound.
   */
  startMixer(onFrame: (seconds: number) => void): PlatformMixer | null;
  /** Stops every sound at once. */
  stop(): void;
  destroy(): void;
  /**
   * Decodes a compressed file. Every platform reads Ogg Vorbis, besides Safari before 18.4. Browsers also read what
   * else they play, such as AAC. Rejects for a file that cannot be read.
   */
  decode(file: Uint8Array): Promise<DecodedAudio>;
}

/** How much of the last sound of a speaker its level is taken from. */
const LEVEL_FRAMES = 1024;

interface HeadlessVoice {
  readonly clip: ClipSamples & { readonly sampleRate: number };
  /** The bus of a stream, or `null` for a placed sound. */
  readonly bus: number | null;
  readonly loop: SoundLoop | null;
  rate: number;
  gain: number;
  /** Where in the clip it is. It is negative while the sound waits for its delay. */
  position: number;
  /** Seconds until it is stopped. */
  left: number;
}

/** Keeps the time of the sounds without making any, so that they end when they would. */
class HeadlessMixer implements PlatformMixer {
  private readonly clips = new Map<number, HeadlessVoice['clip']>();
  private readonly voices = new Map<number, HeadlessVoice>();
  private readonly ended: number[] = [];
  private lastClip = 0;
  private lastVoice = 0;

  advance(seconds: number): void {
    for (const [number, voice] of this.voices) {
      const { clip, loop } = voice;
      const length = clip.left.length / clip.sampleRate;
      voice.position += seconds * (voice.position < 0 ? 1 : voice.rate);
      voice.left -= seconds;
      if (loop && voice.position >= loop.endSec) {
        voice.position = loop.startSec + ((voice.position - loop.startSec) % (loop.endSec - loop.startSec));
      }
      if (voice.left > 0 && (loop || voice.position < length)) continue;
      this.voices.delete(number);
      this.ended.push(number);
    }
  }

  private play(clip: number, voice: Omit<HeadlessVoice, 'clip' | 'left'>): number {
    const samples = this.clips.get(clip);
    if (!samples) return 0;
    this.voices.set(++this.lastVoice, { ...voice, clip: samples, left: Infinity });
    return this.lastVoice;
  }

  addClip({ left, right }: ClipSamples, sampleRate: number): number {
    this.clips.set(++this.lastClip, { left, right, sampleRate });
    return this.lastClip;
  }

  removeClip(clip: number): void {
    this.clips.delete(clip);
  }

  setMasterGain(): void {}
  setBusGain(): void {}
  setRoom(): void {}
  setDistanceModel(): void {}
  setListener(): void {}

  speakerLevel(bus: number): number {
    let sum = 0;
    for (const { clip, bus: own, gain, position } of this.voices.values()) {
      if (own !== bus) continue;
      const end = Math.max(0, Math.round(position * clip.sampleRate));
      const start = Math.max(0, end - LEVEL_FRAMES);
      for (let i = start; i < end; i++) sum += (((clip.left[i]! + clip.right[i]!) / 2) * gain) ** 2;
    }
    return Math.sqrt(sum / LEVEL_FRAMES);
  }

  playStream(clip: number, { bus, gain, loop, offsetSec }: StreamStart): number {
    return this.play(clip, { bus, gain, loop, rate: 1, position: offsetSec });
  }

  fadeStream(voice: number, gain: number, seconds: number, stops: boolean): void {
    const stream = this.voices.get(voice);
    if (!stream) return;
    if (stops) stream.left = seconds;
    else stream.gain = gain;
  }

  playPlaced(clip: number, { gain, rate, loop, delaySec }: PlacedSoundStart): number {
    return this.play(clip, { bus: null, gain, loop, rate, position: -delaySec });
  }

  updatePlaced(voice: number, { gain, rate }: PlacedSoundState): void {
    const placed = this.voices.get(voice);
    if (placed) Object.assign(placed, { gain, rate });
  }

  stopPlaced(voice: number, seconds: number): void {
    const placed = this.voices.get(voice);
    if (placed) placed.left = seconds;
  }

  takeEnded(): number {
    return this.ended.shift() ?? 0;
  }

  /** How many sounds play or wait to. */
  get count(): number {
    return this.voices.size;
  }
}

/** Plays nothing. Time passes for its sounds only through `advance`. */
export class HeadlessAudioSink implements AudioSink {
  private mixer: HeadlessMixer | null = null;
  private onFrame: ((seconds: number) => void) | null = null;

  get running(): boolean {
    return this.mixer !== null;
  }

  /** How many sounds play or wait to. */
  get voiceCount(): number {
    return this.mixer?.count ?? 0;
  }

  startMixer(onFrame: (seconds: number) => void): PlatformMixer {
    this.mixer = new HeadlessMixer();
    this.onFrame = onFrame;
    return this.mixer;
  }

  advance(seconds: number): void {
    this.mixer?.advance(seconds);
    this.onFrame?.(seconds);
  }

  stop(): void {
    this.mixer = null;
    this.onFrame = null;
  }

  destroy(): void {
    this.stop();
  }

  decode(): Promise<DecodedAudio> {
    return Promise.reject(new Error('The headless audio cannot decode files'));
  }
}

import type { PlacedSoundStart, PlatformMixer, StreamStart } from '@periberri/hal';
import type { AudioClip } from './mixer.ts';

/** Samples of clips that do not play are kept in the platform up to this many bytes, to play them again at once. */
const KEPT_BYTES = 64 * 1024 * 1024;

/** A clip that the platform has. */
interface SentClip {
  readonly number: number;
  readonly bytes: number;
  /** How many voices and reverbs need it. */
  uses: number;
}

interface PlayingVoice {
  readonly clip: SentClip;
  readonly onEnd: () => void;
}

/** The sounds of an `AudioMixer` that play in the mixer of the platform. */
export class PlatformSounds {
  readonly mixer: PlatformMixer;
  private readonly sampleRate: number;
  /** The clips that were played longest ago come first. */
  private readonly clips = new Map<AudioClip, SentClip>();
  private readonly playing = new Map<number, PlayingVoice>();
  private idleBytes = 0;

  constructor(mixer: PlatformMixer, sampleRate: number) {
    this.mixer = mixer;
    this.sampleRate = sampleRate;
  }

  /** The number of the clip, which stays in the platform until `release`. */
  private use(clip: AudioClip): SentClip {
    let sent = this.clips.get(clip);
    if (sent) {
      this.clips.delete(clip);
      if (sent.uses === 0) this.idleBytes -= sent.bytes;
    } else {
      const number = this.mixer.addClip(clip, this.sampleRate);
      const sides = clip.left === clip.right ? 1 : 2;
      sent = { number, bytes: clip.left.byteLength * sides, uses: 0 };
    }
    sent.uses++;
    this.clips.set(clip, sent);
    return sent;
  }

  private release(sent: SentClip): void {
    sent.uses--;
    if (sent.uses > 0) return;
    this.idleBytes += sent.bytes;
    if (this.idleBytes <= KEPT_BYTES) return;
    for (const [clip, old] of this.clips) {
      if (old.uses > 0) continue;
      this.clips.delete(clip);
      this.idleBytes -= old.bytes;
      this.mixer.removeClip(old.number);
      if (this.idleBytes <= KEPT_BYTES) return;
    }
  }

  /** The number of an impulse response, which stays in the platform for good. */
  impulseNumber(impulse: AudioClip): number {
    return this.use(impulse).number;
  }

  /** Returns the number of the voice. `onEnd` is called from `reportEnded`, or at once for a clip that cannot play. */
  playStream(clip: AudioClip, stream: StreamStart, onEnd: () => void): number {
    const sent = this.use(clip);
    return this.follow(this.mixer.playStream(sent.number, stream), sent, onEnd);
  }

  playPlaced(clip: AudioClip, sound: PlacedSoundStart, onEnd: () => void): number {
    const sent = this.use(clip);
    return this.follow(this.mixer.playPlaced(sent.number, sound), sent, onEnd);
  }

  private follow(voice: number, clip: SentClip, onEnd: () => void): number {
    if (voice === 0) {
      this.release(clip);
      onEnd();
    } else {
      this.playing.set(voice, { clip, onEnd });
    }
    return voice;
  }

  /** Calls the `onEnd` of the voices that ended. */
  reportEnded(): void {
    for (let voice = this.mixer.takeEnded(); voice !== 0; voice = this.mixer.takeEnded()) {
      const ended = this.playing.get(voice);
      if (!ended) continue;
      this.playing.delete(voice);
      this.release(ended.clip);
      ended.onEnd();
    }
  }
}

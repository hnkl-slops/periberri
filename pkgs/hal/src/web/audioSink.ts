import { AUDIO_SAMPLE_RATE, type AudioSink, type DecodedAudio, type PlatformMixer } from '../index.ts';
import { WebMixer } from './mixer.ts';

/** What the browser takes for an act of the player. A touch counts only on its release. */
const ACTIVATION_EVENTS = ['pointerdown', 'pointerup', 'keydown'];

/** Resumes `context` once the browser allows it. Returns a function that gives up on it. */
function resumeWhenAllowed(context: AudioContext): () => void {
  const resume = (): void => {
    void context.resume();
  };
  const stop = (): void => {
    context.removeEventListener('statechange', check);
    for (const type of ACTIVATION_EVENTS) window.removeEventListener(type, resume, true);
  };
  const check = (): void => {
    if (context.state === 'running') stop();
  };
  context.addEventListener('statechange', check);
  for (const type of ACTIVATION_EVENTS) window.addEventListener(type, resume, true);
  resume();
  check();
  return stop;
}

/** Plays the sound of the game with the Web Audio API. Whoever owns it calls `endFrame` after each frame. */
export class WebAudioSink implements AudioSink {
  private context: AudioContext | null = null;
  private onFrame: ((seconds: number) => void) | null = null;
  private stopWaiting = (): void => {};
  private lastFrameAt = 0;

  /** Browsers let a page sound only after the player has clicked or pressed a key. */
  get running(): boolean {
    return this.context?.state === 'running';
  }

  startMixer(onFrame: (seconds: number) => void): PlatformMixer | null {
    if (typeof AudioContext === 'undefined') {
      console.warn('[periberri] the game plays no sound, because the browser has no Web Audio API');
      return null;
    }
    this.stop();
    const context = new AudioContext({ sampleRate: AUDIO_SAMPLE_RATE, latencyHint: 'interactive' });
    this.context = context;
    this.stopWaiting = resumeWhenAllowed(context);
    this.onFrame = onFrame;
    this.lastFrameAt = performance.now();
    return new WebMixer(context);
  }

  endFrame(): void {
    const now = performance.now();
    this.onFrame?.((now - this.lastFrameAt) / 1000);
    this.lastFrameAt = now;
  }

  stop(): void {
    this.stopWaiting();
    this.onFrame = null;
    void this.context?.close();
    this.context = null;
  }

  destroy(): void {
    this.stop();
  }

  /** It needs no act of the player. */
  async decode(file: Uint8Array): Promise<DecodedAudio> {
    const context = new OfflineAudioContext(2, 1, AUDIO_SAMPLE_RATE);
    // Decoding takes the buffer away, so it gets a copy.
    const decoded = await context.decodeAudioData(file.slice().buffer);
    return { left: decoded.getChannelData(0), right: decoded.getChannelData(decoded.numberOfChannels > 1 ? 1 : 0) };
  }
}

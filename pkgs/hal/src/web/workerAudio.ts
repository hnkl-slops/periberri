/** The sound of a game in a worker. The main thread mixes, since only it has the Web Audio API. */

import type {
  AudioSink,
  ClipSamples,
  DecodedAudio,
  PlacedSoundStart,
  PlacedSoundState,
  PlatformMixer,
  StreamStart,
} from '../index.ts';
import { postToHost, postToWorker, type HostToWorkerMessage, type WorkerToHostMessage } from './workerProtocol.ts';

type MixerCall = Extract<WorkerToHostMessage, { type: 'mixerCall' }>['call'];

/** Buses from this number on are the speakers. */
const FIRST_SPEAKER = 4;

/** Passes the calls of the game to the mixer on the main thread. It numbers clips and voices as that one does. */
class RelayedMixer implements PlatformMixer {
  readonly ended: number[] = [];
  readonly levels = new Map<number, number>();
  private readonly port: MessagePort;
  private readonly clips = new Set<number>();
  private lastClip = 0;
  private lastVoice = 0;

  constructor(port: MessagePort) {
    this.port = port;
  }

  private send(...call: MixerCall): void {
    postToHost(this.port, { type: 'mixerCall', call });
  }

  addClip(samples: ClipSamples, sampleRate: number): number {
    this.send('addClip', samples, sampleRate);
    this.clips.add(++this.lastClip);
    return this.lastClip;
  }

  removeClip(clip: number): void {
    this.clips.delete(clip);
    this.send('removeClip', clip);
  }

  setMasterGain(gain: number): void {
    this.send('setMasterGain', gain);
  }

  setBusGain(bus: number, gain: number): void {
    this.send('setBusGain', bus, gain);
  }

  speakerLevel(bus: number): number {
    return this.levels.get(bus) ?? 0;
  }

  setRoom(clip: number): void {
    this.send('setRoom', clip);
  }

  setDistanceModel(refDistance: number, rolloff: number, maxDistance: number, nearDistance: number): void {
    this.send('setDistanceModel', refDistance, rolloff, maxDistance, nearDistance);
  }

  setListener(position: readonly number[], forward: readonly number[], up: readonly number[]): void {
    this.send('setListener', position, forward, up);
  }

  playStream(clip: number, stream: StreamStart): number {
    if (!this.clips.has(clip)) return 0;
    this.send('playStream', clip, stream);
    return ++this.lastVoice;
  }

  fadeStream(voice: number, gain: number, seconds: number, stops: boolean): void {
    this.send('fadeStream', voice, gain, seconds, stops);
  }

  playPlaced(clip: number, sound: PlacedSoundStart): number {
    if (!this.clips.has(clip)) return 0;
    this.send('playPlaced', clip, sound);
    return ++this.lastVoice;
  }

  updatePlaced(voice: number, sound: PlacedSoundState): void {
    this.send('updatePlaced', voice, sound);
  }

  stopPlaced(voice: number, seconds: number): void {
    this.send('stopPlaced', voice, seconds);
  }

  takeEnded(): number {
    return this.ended.shift() ?? 0;
  }
}

export class WorkerAudioSink implements AudioSink {
  running = false;

  private readonly port: MessagePort;
  private mixer: RelayedMixer | null = null;
  private onFrame: ((seconds: number) => void) | null = null;
  private lastFrameAt = 0;

  constructor(port: MessagePort) {
    this.port = port;
    port.addEventListener('message', this.receive);
  }

  private readonly receive = ({ data }: MessageEvent<HostToWorkerMessage>): void => {
    if (data.type !== 'sound' || !this.mixer) return;
    this.running = data.running;
    this.mixer.ended.push(...data.ended);
    for (const [bus, level] of data.levels) this.mixer.levels.set(bus, level);
  };

  startMixer(onFrame: (seconds: number) => void): PlatformMixer {
    postToHost(this.port, { type: 'openMixer' });
    this.mixer = new RelayedMixer(this.port);
    this.onFrame = onFrame;
    this.lastFrameAt = performance.now();
    return this.mixer;
  }

  /** Called after each frame of the game. */
  endFrame(): void {
    const now = performance.now();
    this.onFrame?.((now - this.lastFrameAt) / 1000);
    this.lastFrameAt = now;
  }

  stop(): void {
    if (!this.mixer) return;
    postToHost(this.port, { type: 'closeMixer' });
    this.mixer = null;
    this.onFrame = null;
    this.running = false;
  }

  destroy(): void {
    this.stop();
    this.port.removeEventListener('message', this.receive);
  }

  decode(): Promise<DecodedAudio> {
    return Promise.reject(new Error('A game in a worker cannot decode sound files yet'));
  }
}

/** Plays on `audio` what a `WorkerAudioSink` at the other end of `port` asks for. */
export class WorkerSoundHost {
  private readonly port: MessagePort;
  private readonly audio: AudioSink;
  private mixer: PlatformMixer | null = null;
  /** How loud each speaker was at the last report. */
  private readonly levels = new Map<number, number>();
  private wasRunning = false;

  constructor(port: MessagePort, audio: AudioSink) {
    this.port = port;
    this.audio = audio;
  }

  open(): void {
    this.levels.clear();
    this.wasRunning = false;
    this.mixer = this.audio.startMixer(() => this.report());
  }

  call([method, ...args]: MixerCall): void {
    const { mixer } = this;
    if (!mixer) return;
    if (method === 'playStream') {
      const { bus } = args[1] as StreamStart;
      if (bus >= FIRST_SPEAKER && !this.levels.has(bus)) this.levels.set(bus, 0);
    }
    (mixer[method] as (...args: unknown[]) => unknown)(...args);
  }

  close(): void {
    this.mixer = null;
    this.audio.stop();
  }

  private report(): void {
    const { mixer, port } = this;
    if (!mixer) return;
    const ended: number[] = [];
    for (let voice = mixer.takeEnded(); voice !== 0; voice = mixer.takeEnded()) ended.push(voice);
    const { running } = this.audio;
    const levels: [bus: number, level: number][] = [];
    for (const [bus, last] of this.levels) {
      const level = mixer.speakerLevel(bus);
      if (level === last) continue;
      this.levels.set(bus, level);
      levels.push([bus, level]);
    }
    if (ended.length === 0 && levels.length === 0 && running === this.wasRunning) return;
    this.wasRunning = running;
    postToWorker(port, { type: 'sound', running, ended, levels });
  }
}

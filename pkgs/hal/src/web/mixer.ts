import type { ClipSamples, PlacedSoundStart, PlacedSoundState, PlatformMixer, SoundLoop, StreamStart } from '../index.ts';

/** Buses by number, as `PlatformMixer` counts them. Those from `FIRST_SPEAKER` on are the speakers, which play into `VOICE`. */
const EFFECTS = 2;
const VOICE = 3;
const FIRST_SPEAKER = 4;

/** Time constant that the changes to a placed sound glide by. */
const GLIDE = 0.05;
/** Time constant that the volumes glide by. */
const VOLUME_GLIDE = 0.015;
/** What air takes of the highs, in dB per metre above `AIR_HZ`. */
const AIR_DB_PER_METRE = 0.2;
const AIR_HZ = 10_000;
/** Two lowpasses of one pole after each other, in the dB that a lowpass of the Web Audio API takes. */
const WALL_Q = 20 * Math.log10(0.5);
/**
 * How many sounds go through the shape of a head, which takes much longer than going to both sides by level. Those farther
 * than `FAR` may take only some of them, so that there are some left for what comes close.
 */
const MOST_WITH_HEAD = 16;
const MOST_FAR_WITH_HEAD = 8;
const FAR = 25;
/** How much of the last sound of a speaker its level is taken from. */
const LEVEL_FRAMES = 1024;

/** The line that the gain of a stream follows. */
interface Fade {
  readonly from: number;
  readonly to: number;
  readonly start: number;
  readonly end: number;
}

interface StreamVoice {
  readonly source: AudioBufferSourceNode;
  readonly gain: GainNode;
  fade: Fade;
}

interface PlacedVoice {
  readonly source: AudioBufferSourceNode;
  readonly level: GainNode;
  readonly send: GainNode;
  readonly wall: BiquadFilterNode;
  readonly through: GainNode;
  readonly air: BiquadFilterNode;
  readonly panner: PannerNode;
  readonly detour: number;
  readonly hasHead: boolean;
  /** Whether it goes through the panner, instead of straight to both sides. */
  hasDirection: boolean;
}

interface Bus {
  readonly input: GainNode;
  /** Hears what a speaker says before its volume. */
  readonly level: AnalyserNode | null;
}

function fadeAt({ from, to, start, end }: Fade, now: number): number {
  return now >= end ? to : from + (to - from) * Math.max(0, (now - start) / (end - start));
}

function runFade({ gain }: GainNode, { from, to, start, end }: Fade): void {
  gain.cancelScheduledValues(start);
  gain.setValueAtTime(from, start);
  if (end > start) gain.linearRampToValueAtTime(to, end);
  else gain.setValueAtTime(to, start);
}

/**
 * Builds the sounds of the game out of the nodes of the Web Audio API, which the browser mixes on a thread of its own.
 * `mixer.rs` of `native/periberri-audio` builds the same for native games, so change them together.
 *
 * ```text
 * stream -> fade -> pan -> (hall) --------------------> bus --+
 * placed -> level -> wall -> through -> air -> panner -> placed -+-> master -> limiter -> the end
 *              +--> send -> room -------------------------^
 * ```
 */
export class WebMixer implements PlatformMixer {
  private readonly context: BaseAudioContext;
  private readonly clips = new Map<number, AudioBuffer>();
  private readonly buses = new Map<number, Bus>();
  private readonly master: GainNode;
  /** Where the placed sounds and their room come together, on their way to `EFFECTS`. */
  private readonly placed: GainNode;
  private readonly roomSend: GainNode;
  private room: ConvolverNode | null = null;
  private readonly halls = new Map<number, ConvolverNode>();
  private readonly streams = new Map<number, StreamVoice>();
  private readonly placedVoices = new Map<number, PlacedVoice>();
  private readonly ended: number[] = [];
  private lastClip = 0;
  private lastVoice = 0;
  private ears: readonly number[] = [0, 0, 0];
  private model = { refDistance: 1, rolloff: 1, maxDistance: 10_000, nearDistance: 0 };
  private readonly samples = new Float32Array(LEVEL_FRAMES);

  constructor(context: BaseAudioContext) {
    this.context = context;
    this.master = context.createGain();
    // Only catches a pile of loud sounds. More of it would flatten a crack into its own tail.
    const limiter = new DynamicsCompressorNode(context, { threshold: -1, knee: 0, ratio: 20, attack: 0.001, release: 0.1 });
    this.master.connect(limiter).connect(context.destination);
    for (let bus = 0; bus < FIRST_SPEAKER; bus++) {
      const input = context.createGain();
      input.connect(this.master);
      this.buses.set(bus, { input, level: null });
    }
    this.placed = context.createGain();
    this.placed.connect(this.openBus(EFFECTS).input);
    this.roomSend = context.createGain();
  }

  addClip({ left, right }: ClipSamples, sampleRate: number): number {
    const sides = left === right ? [left] : [left, right];
    const buffer = new AudioBuffer({ length: Math.max(1, left.length), numberOfChannels: sides.length, sampleRate });
    sides.forEach((samples, channel) => buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, channel));
    this.clips.set(++this.lastClip, buffer);
    return this.lastClip;
  }

  removeClip(clip: number): void {
    this.clips.delete(clip);
    this.halls.get(clip)?.disconnect();
    this.halls.delete(clip);
  }

  setMasterGain(gain: number): void {
    this.glideVolume(this.master, gain);
  }

  setBusGain(bus: number, gain: number): void {
    this.glideVolume(this.openBus(bus).input, gain);
  }

  private glideVolume({ gain }: GainNode, value: number): void {
    gain.setTargetAtTime(value, this.context.currentTime, VOLUME_GLIDE);
  }

  private openBus(bus: number): Bus {
    const known = this.buses.get(bus);
    if (known) return known;
    const input = this.context.createGain();
    input.connect(this.openBus(VOICE).input);
    const opened: Bus = { input, level: new AnalyserNode(this.context, { fftSize: LEVEL_FRAMES }) };
    this.buses.set(bus, opened);
    return opened;
  }

  speakerLevel(bus: number): number {
    const level = this.buses.get(bus)?.level;
    if (!level) return 0;
    level.getFloatTimeDomainData(this.samples);
    let sum = 0;
    for (const sample of this.samples) sum += sample * sample;
    return Math.sqrt(sum / LEVEL_FRAMES);
  }

  setRoom(clip: number): void {
    if (this.room) {
      this.roomSend.disconnect();
      this.room.disconnect();
    }
    this.room = this.createReverb(clip);
    if (this.room) this.roomSend.connect(this.room).connect(this.placed);
  }

  private createReverb(impulse: number): ConvolverNode | null {
    const buffer = this.clips.get(impulse);
    if (!buffer) return null;
    // The node takes only what has the rate of the context.
    if (buffer.sampleRate !== this.context.sampleRate) {
      console.warn(`[periberri] an impulse response must have ${this.context.sampleRate} samples a second`);
      return null;
    }
    return new ConvolverNode(this.context, { buffer });
  }

  setDistanceModel(refDistance: number, rolloff: number, maxDistance: number, nearDistance: number): void {
    this.model = { refDistance, rolloff, maxDistance, nearDistance };
  }

  setListener(position: readonly number[], forward: readonly number[], up: readonly number[]): void {
    this.ears = position;
    const { listener } = this.context;
    const [x, y, z] = position as [number, number, number];
    const [fx, fy, fz] = forward as [number, number, number];
    const [ux, uy, uz] = up as [number, number, number];
    // Firefox has only the older functions.
    if (!listener.positionX) {
      listener.setPosition(x, y, z);
      listener.setOrientation(fx, fy, fz, ux, uy, uz);
      return;
    }
    listener.positionX.value = x;
    listener.positionY.value = y;
    listener.positionZ.value = z;
    listener.forwardX.value = fx;
    listener.forwardY.value = fy;
    listener.forwardZ.value = fz;
    listener.upX.value = ux;
    listener.upY.value = uy;
    listener.upZ.value = uz;
  }

  /** Makes the source of the next voice, or `null` without such a clip. */
  private createSource(clip: number, loop: SoundLoop | null): AudioBufferSourceNode | null {
    const buffer = this.clips.get(clip);
    if (!buffer) return null;
    const source = new AudioBufferSourceNode(this.context, {
      buffer,
      ...(loop ? { loop: true, loopStart: loop.startSec, loopEnd: loop.endSec } : {}),
    });
    const voice = ++this.lastVoice;
    source.onended = () => {
      this.streams.delete(voice);
      this.placedVoices.delete(voice);
      this.ended.push(voice);
    };
    return source;
  }

  playStream(clip: number, { bus: busNumber, gain: level, pan, loop, offsetSec, hall }: StreamStart): number {
    const { context } = this;
    const bus = this.openBus(busNumber);
    const source = this.createSource(clip, loop);
    if (!source) return 0;
    const now = context.currentTime;
    const gain = context.createGain();
    const fade: Fade = { from: level, to: level, start: now, end: now };
    runFade(gain, fade);
    source.connect(gain);
    if (bus.level) gain.connect(bus.level);
    if (pan !== 0) {
      gain.connect(new StereoPannerNode(context, { pan })).connect(bus.input);
    } else if (hall) {
      gain.connect(new GainNode(context, { gain: hall.dry })).connect(bus.input);
      const reverb = this.openHall(hall.impulse, bus);
      if (reverb) gain.connect(new GainNode(context, { gain: hall.wet })).connect(reverb);
    } else {
      gain.connect(bus.input);
    }
    source.start(now, offsetSec);
    this.streams.set(this.lastVoice, { source, gain, fade });
    return this.lastVoice;
  }

  private openHall(impulse: number, bus: Bus): ConvolverNode | null {
    const known = this.halls.get(impulse);
    if (known) return known;
    const reverb = this.createReverb(impulse);
    if (!reverb) return null;
    reverb.connect(bus.input);
    this.halls.set(impulse, reverb);
    return reverb;
  }

  fadeStream(voice: number, gain: number, seconds: number, stops: boolean): void {
    const stream = this.streams.get(voice);
    if (!stream) return;
    const now = this.context.currentTime;
    stream.fade = { from: fadeAt(stream.fade, now), to: gain, start: now, end: now + seconds };
    runFade(stream.gain, stream.fade);
    if (stops) stream.source.stop(now + seconds);
  }

  /** How far a place is, and whether a sound there has a direction. */
  private hear(at: PlacedSoundState['at']): { distance: number; hasDirection: boolean } {
    if (!at) return { distance: 0, hasDirection: false };
    const distance = Math.hypot(at[0] - this.ears[0]!, at[1] - this.ears[1]!, at[2] - this.ears[2]!);
    return { distance, hasDirection: distance > Math.max(this.model.nearDistance, 1e-6) };
  }

  /** The share of the level that is left at a distance. */
  private gainAt(distance: number): number {
    const { refDistance, rolloff, maxDistance } = this.model;
    return (Math.max(Math.min(distance, maxDistance), refDistance) / refDistance) ** -rolloff;
  }

  private mayHaveHead(distance: number): boolean {
    let count = 0;
    for (const { hasHead } of this.placedVoices.values()) if (hasHead) count++;
    return count < (distance > FAR ? MOST_FAR_WITH_HEAD : MOST_WITH_HEAD);
  }

  playPlaced(clip: number, sound: PlacedSoundStart): number {
    const { context, model } = this;
    const source = this.createSource(clip, sound.loop);
    if (!source) return 0;
    const { distance, hasDirection } = this.hear(sound.at);
    const hasHead = sound.echoDetour === undefined && sound.at !== undefined && this.mayHaveHead(distance);
    const detour = sound.echoDetour ?? 0;
    source.playbackRate.value = sound.rate;

    const begins = context.currentTime + sound.delaySec;
    const level = new GainNode(context, { gain: sound.gain });
    if (sound.fadeInSec > 0) runFade(level, { from: 0, to: sound.gain, start: begins, end: begins + sound.fadeInSec });
    const [positionX, positionY, positionZ] = sound.at ?? [0, 0, 0];
    const voice: PlacedVoice = {
      source,
      level,
      send: new GainNode(context, { gain: sound.reverbSend * this.gainAt(distance) }),
      wall: new BiquadFilterNode(context, { type: 'lowpass', Q: WALL_Q, frequency: sound.cutoffHz }),
      through: new GainNode(context, { gain: sound.throughGain }),
      air: new BiquadFilterNode(context, {
        type: 'highshelf',
        frequency: AIR_HZ,
        gain: -AIR_DB_PER_METRE * (distance + detour),
      }),
      panner: new PannerNode(context, {
        panningModel: hasHead ? 'HRTF' : 'equalpower',
        distanceModel: 'exponential',
        refDistance: model.refDistance,
        rolloffFactor: model.rolloff,
        // Both sides in one, since a direction is lost in the sides that a stereo clip has of its own.
        channelCount: 1,
        channelCountMode: 'explicit',
        positionX,
        positionY,
        positionZ,
      }),
      detour,
      hasHead,
      hasDirection,
    };
    source.connect(level);
    level.connect(voice.send).connect(this.roomSend);
    level.connect(voice.wall).connect(voice.through);
    voice.air.connect(voice.panner).connect(this.placed);
    this.direct(voice);
    source.start(begins);
    this.placedVoices.set(this.lastVoice, voice);
    return this.lastVoice;
  }

  private direct({ through, air, hasDirection }: PlacedVoice): void {
    through.disconnect();
    through.connect(hasDirection ? air : this.placed);
  }

  updatePlaced(voice: number, sound: PlacedSoundState): void {
    const placed = this.placedVoices.get(voice);
    if (!placed) return;
    const { distance, hasDirection } = this.hear(sound.at);
    const now = this.context.currentTime;
    const glide = (param: AudioParam, value: number): void => {
      param.setTargetAtTime(value, now, GLIDE);
    };
    glide(placed.source.playbackRate, sound.rate);
    glide(placed.level.gain, sound.gain);
    glide(placed.send.gain, sound.reverbSend * this.gainAt(distance));
    glide(placed.wall.frequency, sound.cutoffHz);
    glide(placed.through.gain, sound.throughGain);
    glide(placed.air.gain, -AIR_DB_PER_METRE * (distance + placed.detour));
    if (sound.at) {
      glide(placed.panner.positionX, sound.at[0]);
      glide(placed.panner.positionY, sound.at[1]);
      glide(placed.panner.positionZ, sound.at[2]);
    }
    if (placed.hasDirection === hasDirection) return;
    placed.hasDirection = hasDirection;
    this.direct(placed);
  }

  stopPlaced(voice: number, seconds: number): void {
    const placed = this.placedVoices.get(voice);
    if (!placed) return;
    const now = this.context.currentTime;
    if (seconds > 0) placed.level.gain.setTargetAtTime(0, now, seconds / 3);
    placed.source.stop(now + seconds);
  }

  takeEnded(): number {
    return this.ended.shift() ?? 0;
  }
}

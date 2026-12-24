import {
  BinaryReader,
  BinaryWriter,
  NO_SYM,
  PbcBinaryOp,
  PbcOp,
  PbcUnaryOp,
  PbcValTag,
  decodePbc,
  type DecodedPbc,
  type PbcConstValue,
  type PbcEncodedArg,
  type PbcLineEntry,
} from './bytecode.ts';
import { parseInlineMarkup, type ParsedMarkup } from './markup.ts';
import type { SceneNameArgument } from './sceneNames.ts';

export type ArgRuntimeValue = string | number | boolean | null;

export interface ResolvedDirective {
  name: string;
  positional: ArgRuntimeValue[];
  named: Record<string, ArgRuntimeValue>;
}

export interface ActiveTween {
  id: number;
  channelId: string;
  directive: string;
  target: string;
  targetState: Record<string, ArgRuntimeValue>;
  elapsed: number;
  duration: number;
  async: boolean;
  unskippable: boolean;
  parallelGroup: number;
}

export interface ActorStageState {
  id: string;
  visible: boolean;
  pose?: string;
  face?: string;
  at?: string;
  x: number;
  y: number;
  dx: number;
  dy: number;
}

export interface StageState {
  background?: string;
  bgm?: string;
  bgs?: string;
  actors: Record<string, ActorStageState>;
}

export interface ActiveUtterance {
  lineIndex: number;
  stringId: number;
  lineIdHash: number;
  speaker?: string;
  displayName?: string;
  face?: string;
  voice?: string;
  rawText: string;
  markup: ParsedMarkup;
  visibleChars: number;
  fullyRevealed: boolean;
  waitingForMidClick: boolean;
  nextWaitIdx: number;
  firedCueIndices: number[];
  autoElapsed: number;
}

export interface ChoiceOptionView {
  index: number;
  stringId: number;
  lineIdHash: number;
  text: string;
  markup: ParsedMarkup;
}

export interface RunnerChoicePrompt {
  options: ChoiceOptionView[];
}

export type SkipMode = 'none' | 'read' | 'force';

export interface RunnerInputEvents {
  /** Channels receiving a player advance/confirm click this frame */
  advanceChannels?: readonly string[];
  /** Convenience: apply advance to all active channels */
  advanceAll?: boolean;
  /** Skip mode applied during this step */
  skipMode?: SkipMode;
  /** Enable voice-aware auto-advance */
  autoMode?: boolean;
  /** Remaining voice playback seconds per channel */
  voiceRemainingByChannel?: Record<string, number>;
}

export type RunnerEvent =
  | { type: 'scene_started'; channelId: string; scene: string; title?: string }
  | { type: 'scene_ended'; channelId: string; scene: string }
  | { type: 'utterance'; channelId: string; utterance: ActiveUtterance }
  | { type: 'page_break'; channelId: string }
  | { type: 'choices'; channelId: string; options: ChoiceOptionView[] }
  | { type: 'directive'; channelId: string; directive: ResolvedDirective; snapped: boolean }
  | {
      type: 'transition';
      channelId: string;
      args: ResolvedDirective;
      staged: ResolvedDirective[];
      snapped: boolean;
    }
  | { type: 'tween_started'; channelId: string; tween: ActiveTween }
  | { type: 'tween_finished'; channelId: string; tween: ActiveTween; snapped: boolean }
  | { type: 'cue_fired'; channelId: string; cueName: string; charIndex: number }
  | {
      type: 'host_proc';
      channelId: string;
      procId: number;
      name: string;
      positional: ArgRuntimeValue[];
      named: Record<string, ArgRuntimeValue>;
      result: ArgRuntimeValue;
    };

export interface RunnerStepResult {
  events: RunnerEvent[];
}

export type LocaleResolver = (stringId: number) => string | undefined;

export type HostProcHandler = (
  ctx: {
    channelId: string;
    procId: number;
    name: string;
    positional: ArgRuntimeValue[];
    named: Record<string, ArgRuntimeValue>;
  },
) => ArgRuntimeValue | void;

export interface DialogueRunnerConfig {
  pbc: Uint8Array | DecodedPbc;
  localeResolver?: LocaleResolver;
  fallbackStrings?: ReadonlyMap<number, string>;
  hostProcs?: Record<string, HostProcHandler>;
  hostProcsById?: ReadonlyMap<number, HostProcHandler>;
  charsPerSecond?: number;
  autoCharDelay?: number;
  autoBaseDelay?: number;
  autoPostVoicePad?: number;
}

interface CallFrame {
  kind: 'proc' | 'cue';
  returnPc: number;
  locals: ArgRuntimeValue[];
}

interface PendingChoiceInternal {
  stringId: number;
  lineIdHash: number;
  targetPc: number;
}

type ChannelWaitMode =
  | 'running'
  | 'utterance'
  | 'choice'
  | 'tween'
  | 'parallel'
  | 'ended';

interface ChannelRuntime {
  id: string;
  sceneName: string;
  pc: number;
  waitMode: ChannelWaitMode;
  callStack: CallFrame[];
  evalStack: ArgRuntimeValue[];
  utterance: ActiveUtterance | null;
  pendingChoices: PendingChoiceInternal[];
  inTransition: boolean;
  transitionArgs: ResolvedDirective | null;
  stagedDirectives: ResolvedDirective[];
  inParallel: boolean;
  activeParallelGroup: number;
  blockingTweenId: number;
  stage: StageState;
  activeTweens: ActiveTween[];
}

export interface ChannelSnapshot {
  id: string;
  sceneName: string;
  pc: number;
  waitMode: ChannelWaitMode;
  utterance: ActiveUtterance | null;
  choices: ChoiceOptionView[] | null;
  stage: StageState;
  activeTweens: ActiveTween[];
  callStackDepth: number;
}

const VM_STATE_MAGIC = 0x4d564c50; // "PLVM"
const VM_STATE_VERSION = 1;
const MAX_STEPS_PER_TICK = 2048;

/** The characters between the pause an utterance has passed and the one it types up to. */
function getTypingSpan({ markup, nextWaitIdx }: ActiveUtterance): { readonly start: number; readonly end: number } {
  return {
    start: nextWaitIdx === 0 ? 0 : (markup.waits[nextWaitIdx - 1] ?? markup.plainLength),
    end: markup.waits[nextWaitIdx] ?? markup.plainLength,
  };
}

function cloneStage(stage: StageState): StageState {
  const actors: Record<string, ActorStageState> = {};
  for (const [k, v] of Object.entries(stage.actors)) {
    actors[k] = { ...v };
  }
  return {
    ...(stage.background !== undefined ? { background: stage.background } : {}),
    ...(stage.bgm !== undefined ? { bgm: stage.bgm } : {}),
    ...(stage.bgs !== undefined ? { bgs: stage.bgs } : {}),
    actors,
  };
}

function asNumber(v: ArgRuntimeValue | undefined, fallback = 0): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function asString(v: ArgRuntimeValue | undefined): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

function asBool(v: ArgRuntimeValue | undefined): boolean {
  return Boolean(v);
}

/**
 * Multi-channel `.pbc` coroutine VM supporting `@proc` call stacks, Tween target-state snapping,
 * read-skip / Ctrl force-skip, voice-aware auto-advance, inline `[!cue]` firing, and binary state
 * serialization for clean mid-dialogue saves & Backlog Jump.
 */
export class DialogueRunner {
  private readonly pbc: DecodedPbc;
  private readonly scenesByName = new Map<string, number>();
  private readonly importNamesById = new Map<number, string>();
  private localeResolver?: LocaleResolver;
  private readonly fallbackStrings: ReadonlyMap<number, string>;
  private readonly hostProcsByName = new Map<string, HostProcHandler>();
  private readonly hostProcsById = new Map<number, HostProcHandler>();
  private readonly channels = new Map<string, ChannelRuntime>();
  private readonly readLines = new Set<number>();
  private nextTweenId = 1;
  private nextParallelGroup = 1;

  readonly charsPerSecond: number;
  readonly autoCharDelay: number;
  readonly autoBaseDelay: number;
  readonly autoPostVoicePad: number;

  constructor(config: DialogueRunnerConfig) {
    this.pbc = config.pbc instanceof Uint8Array ? decodePbc(config.pbc) : config.pbc;
    this.localeResolver = config.localeResolver;
    this.fallbackStrings = config.fallbackStrings ?? new Map();
    this.charsPerSecond = config.charsPerSecond ?? 40;
    this.autoCharDelay = config.autoCharDelay ?? 0.06;
    this.autoBaseDelay = config.autoBaseDelay ?? 0.8;
    this.autoPostVoicePad = config.autoPostVoicePad ?? 0.4;

    for (let i = 0; i < this.pbc.scenes.length; i++) {
      const scene = this.pbc.scenes[i]!;
      const name = this.pbc.symbols[scene.nameSym]!;
      this.scenesByName.set(name, i);
    }
    for (const imp of this.pbc.imports) {
      const name = this.pbc.symbols[imp.nameSym]!;
      this.importNamesById.set(imp.procId, name);
    }

    if (config.hostProcs) {
      for (const [name, fn] of Object.entries(config.hostProcs)) {
        this.hostProcsByName.set(name, fn);
      }
    }
    if (config.hostProcsById) {
      for (const [id, fn] of config.hostProcsById.entries()) {
        this.hostProcsById.set(id, fn);
      }
    }
  }

  setLocaleResolver(resolver: LocaleResolver | undefined): void {
    this.localeResolver = resolver;
  }

  /**
   * Takes the lines on the screen from the resolver again, after it changed its language.
   * A line that is being typed goes on from the same pause, as far between the pauses as it was.
   */
  reloadTexts(): void {
    for (const { utterance } of this.channels.values()) {
      if (!utterance) continue;
      const before = getTypingSpan(utterance);
      const progress = before.end > before.start ? (utterance.visibleChars - before.start) / (before.end - before.start) : 1;
      const { text, displayName } = this.resolveLine(utterance.lineIdHash)!;
      utterance.rawText = text;
      utterance.markup = parseInlineMarkup(text);
      if (displayName !== undefined) utterance.displayName = displayName;
      const after = getTypingSpan(utterance);
      utterance.visibleChars = utterance.fullyRevealed
        ? utterance.markup.plainLength
        : after.start + (after.end - after.start) * progress;
    }
  }

  /** The markup and the display name of a line in the language of the resolver, or undefined for a line the script does not have. */
  resolveLine(lineIdHash: number): { readonly text: string; readonly displayName?: string } | undefined {
    const line = this.pbc.lines.find((entry) => entry.lineIdHash === lineIdHash);
    if (!line) return undefined;
    const text = this.resolveString(line.stringId);
    if (line.displayNameStringId === 0) return { text };
    return { text, displayName: this.resolveString(line.displayNameStringId) };
  }

  /** The title of a scene in the language of the resolver, or undefined for a scene without one. */
  resolveSceneTitle(sceneName: string): string | undefined {
    const scene = this.pbc.scenes[this.scenesByName.get(sceneName) ?? -1];
    return scene && scene.titleStringId !== 0 ? this.resolveString(scene.titleStringId) : undefined;
  }

  registerHostProc(name: string, handler: HostProcHandler): void {
    this.hostProcsByName.set(name, handler);
  }

  markLineRead(lineIdHash: number): void {
    this.readLines.add(lineIdHash >>> 0);
  }

  isLineRead(lineIdHash: number): boolean {
    return this.readLines.has(lineIdHash >>> 0);
  }

  getReadLines(): number[] {
    return Array.from(this.readLines);
  }

  private resolveString(stringId: number): string {
    if (stringId === 0) return '';
    const localized = this.localeResolver?.(stringId);
    if (localized !== undefined) return localized;
    return this.fallbackStrings.get(stringId) ?? `[missing:${stringId}]`;
  }

  startScene<Name extends string>(channelId: string, sceneName: SceneNameArgument<Name>): void {
    const sceneIdx = this.scenesByName.get(sceneName);
    if (sceneIdx === undefined) {
      throw new Error(`Unknown dialogue scene: "${sceneName}"`);
    }
    const scene = this.pbc.scenes[sceneIdx]!;
    const existing = this.channels.get(channelId);
    const stage: StageState = existing ? existing.stage : { actors: {} };

    this.channels.set(channelId, {
      id: channelId,
      sceneName,
      pc: scene.pc,
      waitMode: 'running',
      callStack: [],
      evalStack: [],
      utterance: null,
      pendingChoices: [],
      inTransition: false,
      transitionArgs: null,
      stagedDirectives: [],
      inParallel: false,
      activeParallelGroup: 0,
      blockingTweenId: 0,
      stage,
      activeTweens: [],
    });
  }

  stopChannel(channelId: string): boolean {
    return this.channels.delete(channelId);
  }

  getChannelState(channelId: string): ChannelSnapshot | undefined {
    const ch = this.channels.get(channelId);
    if (!ch) return undefined;
    const choices =
      ch.waitMode === 'choice' ? this.buildChoiceViews(ch.pendingChoices) : null;
    return {
      id: ch.id,
      sceneName: ch.sceneName,
      pc: ch.pc,
      waitMode: ch.waitMode,
      utterance: ch.utterance ? { ...ch.utterance, firedCueIndices: [...ch.utterance.firedCueIndices] } : null,
      choices,
      stage: cloneStage(ch.stage),
      activeTweens: ch.activeTweens.map((t) => ({ ...t, targetState: { ...t.targetState } })),
      callStackDepth: ch.callStack.length,
    };
  }

  selectChoice(channelId: string, index: number): void {
    const ch = this.channels.get(channelId);
    if (!ch || ch.waitMode !== 'choice') {
      throw new Error(`Channel "${channelId}" is not waiting for a choice`);
    }
    const opt = ch.pendingChoices[index];
    if (!opt) {
      throw new Error(`Invalid choice index ${index} for channel "${channelId}"`);
    }
    this.markLineRead(opt.lineIdHash);
    ch.pc = opt.targetPc;
    ch.pendingChoices = [];
    ch.waitMode = 'running';
  }

  step(dt: number, input?: RunnerInputEvents): RunnerStepResult {
    const events: RunnerEvent[] = [];
    const advanceSet = new Set(input?.advanceChannels ?? []);
    const skipMode: SkipMode = input?.skipMode ?? 'none';
    const autoMode = input?.autoMode ?? false;

    for (const ch of this.channels.values()) {
      if (ch.waitMode === 'ended') continue;
      const advance = Boolean(input?.advanceAll) || advanceSet.has(ch.id);
      const voiceRemaining = input?.voiceRemainingByChannel?.[ch.id] ?? 0;
      this.stepChannel(ch, dt, advance, skipMode, autoMode, voiceRemaining, events);
    }

    return { events };
  }

  private stepChannel(
    ch: ChannelRuntime,
    dt: number,
    advance: boolean,
    skipMode: SkipMode,
    autoMode: boolean,
    voiceRemaining: number,
    events: RunnerEvent[],
  ): void {
    let consumeAdvance = advance;

    // 1. Update active tweens (or snap immediately if skipping and skippable)
    if (ch.activeTweens.length > 0) {
      const canSnapAll =
        skipMode !== 'none' && ch.activeTweens.every((t) => !t.unskippable);
      if (canSnapAll) {
        this.snapChannelTweens(ch, events);
      } else {
        this.advanceChannelTweens(ch, dt, events);
      }
    }

    // 2. Main execution loop (supports multi-step skip in a single frame until a stop condition)
    for (let iter = 0; iter < MAX_STEPS_PER_TICK; iter++) {
      if (ch.waitMode === 'ended' || ch.waitMode === 'choice') {
        break;
      }

      if (ch.waitMode === 'tween') {
        const stillBlocking = ch.activeTweens.some((t) => t.id === ch.blockingTweenId);
        if (!stillBlocking) {
          ch.blockingTweenId = 0;
          ch.waitMode = 'running';
        } else {
          break;
        }
      }

      if (ch.waitMode === 'parallel') {
        const stillPending = ch.activeTweens.some(
          (t) => t.parallelGroup === ch.activeParallelGroup && !t.async,
        );
        if (!stillPending) {
          ch.activeParallelGroup = 0;
          ch.waitMode = 'running';
        } else {
          break;
        }
      }

      if (ch.waitMode === 'utterance' && ch.utterance) {
        const u = ch.utterance;
        const canSkipLine =
          skipMode === 'force' || (skipMode === 'read' && this.isLineRead(u.lineIdHash));

        if (canSkipLine) {
          // Reveal all text, fire any remaining inline cues, snap any tweens spawned, and advance
          u.visibleChars = u.markup.plainLength;
          u.fullyRevealed = true;
          u.waitingForMidClick = false;
          this.firePendingInlineCues(ch, u, true, events);
          if (ch.activeTweens.every((t) => !t.unskippable)) {
            this.snapChannelTweens(ch, events);
          }
          this.markLineRead(u.lineIdHash);
          ch.waitMode = 'running';
          continue;
        }

        // Handle explicit click advance
        if (consumeAdvance) {
          consumeAdvance = false;
          if (u.waitingForMidClick) {
            u.waitingForMidClick = false;
            u.nextWaitIdx++;
          } else if (!u.fullyRevealed) {
            // Click reveals up to next [wait] or full line
            const nextWait = u.markup.waits[u.nextWaitIdx];
            if (nextWait !== undefined) {
              u.visibleChars = nextWait;
              u.waitingForMidClick = true;
            } else {
              u.visibleChars = u.markup.plainLength;
              u.fullyRevealed = true;
            }
            this.firePendingInlineCues(ch, u, false, events);
            break;
          } else {
            // Advance to next statement
            this.markLineRead(u.lineIdHash);
            ch.waitMode = 'running';
            continue;
          }
        }

        // Advance typewriter reveal
        if (!u.fullyRevealed && !u.waitingForMidClick && dt > 0) {
          const speedMult = this.getSpeedMultiplierAt(u.markup, Math.floor(u.visibleChars));
          const targetNext = u.visibleChars + dt * this.charsPerSecond * speedMult;
          const nextWait = u.markup.waits[u.nextWaitIdx];

          if (nextWait !== undefined && targetNext >= nextWait) {
            u.visibleChars = nextWait;
            u.waitingForMidClick = true;
          } else if (targetNext >= u.markup.plainLength) {
            u.visibleChars = u.markup.plainLength;
            u.fullyRevealed = true;
          } else {
            u.visibleChars = targetNext;
          }

          this.firePendingInlineCues(ch, u, false, events);
        }

        // Voice-aware auto-advance when fully revealed (or auto-resume mid-line [wait])
        if (autoMode && (u.fullyRevealed || u.waitingForMidClick) && dt > 0) {
          u.autoElapsed += dt;
          if (u.waitingForMidClick) {
            if (u.autoElapsed >= this.autoBaseDelay * 0.5) {
              u.autoElapsed = 0;
              u.waitingForMidClick = false;
              u.nextWaitIdx++;
            }
          } else {
            const textDelay = u.markup.plainLength * this.autoCharDelay + this.autoBaseDelay;
            const voiceDelay = voiceRemaining > 0 ? voiceRemaining + this.autoPostVoicePad : 0;
            const requiredDelay = Math.max(textDelay, voiceDelay);
            if (u.autoElapsed >= requiredDelay) {
              this.markLineRead(u.lineIdHash);
              ch.waitMode = 'running';
              continue;
            }
          }
        }

        break;
      }

      // Execute next bytecode instruction
      if (ch.waitMode === 'running') {
        this.executeNextInstruction(ch, skipMode, events);
      }
    }
  }

  private getSpeedMultiplierAt(markup: ParsedMarkup, charIdx: number): number {
    for (let i = markup.speeds.length - 1; i >= 0; i--) {
      const span = markup.speeds[i]!;
      if (charIdx >= span.start && charIdx < span.end) {
        return span.speed;
      }
    }
    return 1;
  }

  private firePendingInlineCues(
    ch: ChannelRuntime,
    u: ActiveUtterance,
    snapped: boolean,
    events: RunnerEvent[],
  ): void {
    const lineMeta = this.pbc.lines[u.lineIndex];
    if (!lineMeta) return;

    const revealedCount = Math.floor(u.visibleChars);
    for (let i = 0; i < u.markup.cues.length; i++) {
      if (u.firedCueIndices.includes(i)) continue;
      const trigger = u.markup.cues[i]!;
      if (revealedCount >= trigger.charIndex) {
        u.firedCueIndices.push(i);
        events.push({
          type: 'cue_fired',
          channelId: ch.id,
          cueName: trigger.name,
          charIndex: trigger.charIndex,
        });
        const cueDef = lineMeta.cues.find((c) => this.pbc.symbols[c.nameSym] === trigger.name);
        if (cueDef) {
          this.executeInlineCueSubroutine(ch, cueDef.pc, snapped, events);
        }
      }
    }
  }

  private executeInlineCueSubroutine(
    ch: ChannelRuntime,
    cuePc: number,
    snapped: boolean,
    events: RunnerEvent[],
  ): void {
    const savedPc = ch.pc;
    const savedWaitMode = ch.waitMode;
    const baseDepth = ch.callStack.length;
    ch.callStack.push({ kind: 'cue', returnPc: savedPc, locals: [] });
    ch.pc = cuePc;
    ch.waitMode = 'running';

    for (let guard = 0; guard < 128 && ch.callStack.length > baseDepth; guard++) {
      this.executeNextInstruction(ch, snapped ? 'force' : 'none', events);
    }

    ch.pc = savedPc;
    ch.waitMode = savedWaitMode;
  }

  private advanceChannelTweens(ch: ChannelRuntime, dt: number, events: RunnerEvent[]): void {
    const remaining: ActiveTween[] = [];
    for (const tween of ch.activeTweens) {
      tween.elapsed += dt;
      if (tween.elapsed >= tween.duration) {
        tween.elapsed = tween.duration;
        this.applyTargetState(ch.stage, tween.directive, tween.target, tween.targetState);
        events.push({
          type: 'tween_finished',
          channelId: ch.id,
          tween: { ...tween, targetState: { ...tween.targetState } },
          snapped: false,
        });
      } else {
        remaining.push(tween);
      }
    }
    ch.activeTweens = remaining;
  }

  private snapChannelTweens(ch: ChannelRuntime, events: RunnerEvent[]): void {
    const remaining: ActiveTween[] = [];
    for (const tween of ch.activeTweens) {
      if (tween.unskippable) {
        remaining.push(tween);
        continue;
      }
      tween.elapsed = tween.duration;
      this.applyTargetState(ch.stage, tween.directive, tween.target, tween.targetState);
      events.push({
        type: 'tween_finished',
        channelId: ch.id,
        tween: { ...tween, targetState: { ...tween.targetState } },
        snapped: true,
      });
    }
    ch.activeTweens = remaining;
  }

  private resolveConstValue(ch: ChannelRuntime, val: PbcConstValue): ArgRuntimeValue {
    if (val.tag === PbcValTag.Bool) return val.value;
    if (val.tag === PbcValTag.Number) return val.value;
    if (val.tag === PbcValTag.Symbol) return this.pbc.symbols[val.symId] ?? null;
    if (val.tag === PbcValTag.ParamRef) {
      const top = ch.callStack[ch.callStack.length - 1];
      return top?.locals[val.slot] ?? null;
    }
    return null;
  }

  private resolveArgs(ch: ChannelRuntime, args: readonly PbcEncodedArg[]): {
    positional: ArgRuntimeValue[];
    named: Record<string, ArgRuntimeValue>;
  } {
    const positional: ArgRuntimeValue[] = [];
    const named: Record<string, ArgRuntimeValue> = {};
    for (const arg of args) {
      const val = this.resolveConstValue(ch, arg.value);
      if (arg.nameSym === NO_SYM) {
        positional.push(val);
      } else {
        const key = this.pbc.symbols[arg.nameSym]!;
        named[key] = val;
      }
    }
    return { positional, named };
  }

  private applyDirectiveToStage(stage: StageState, dir: ResolvedDirective): void {
    if (dir.name === 'background') {
      const bg = asString(dir.positional[0] ?? dir.named['id']);
      if (bg !== undefined) stage.background = bg;
      return;
    }
    if (dir.name === 'bgm') {
      const id = asString(dir.positional[0] ?? dir.named['id']);
      if (id !== undefined) stage.bgm = id;
      return;
    }
    if (dir.name === 'bgs') {
      const id = asString(dir.positional[0] ?? dir.named['id']);
      if (id !== undefined) stage.bgs = id;
      return;
    }
    if (
      dir.name === 'show' ||
      dir.name === 'hide' ||
      dir.name === 'move' ||
      dir.name === 'face' ||
      dir.name === 'pose'
    ) {
      const actorId = asString(dir.positional[0] ?? dir.named['who'] ?? dir.named['actor']);
      if (!actorId) return;
      const actor: ActorStageState = stage.actors[actorId] ?? {
        id: actorId,
        visible: true,
        x: 0,
        y: 0,
        dx: 0,
        dy: 0,
      };
      if (dir.name === 'show') {
        actor.visible = true;
        const pose = asString(dir.named['pose']);
        const face = asString(dir.named['face']);
        const at = asString(dir.named['at']);
        if (pose !== undefined) actor.pose = pose;
        if (face !== undefined) actor.face = face;
        if (at !== undefined) actor.at = at;
      } else if (dir.name === 'hide') {
        actor.visible = false;
      } else if (dir.name === 'face') {
        const face = asString(dir.positional[1] ?? dir.named['face']);
        if (face !== undefined) actor.face = face;
      } else if (dir.name === 'pose') {
        const pose = asString(dir.positional[1] ?? dir.named['pose']);
        if (pose !== undefined) actor.pose = pose;
      } else if (dir.name === 'move') {
        if (dir.named['x'] !== undefined) actor.x = asNumber(dir.named['x'], actor.x);
        if (dir.named['y'] !== undefined) actor.y = asNumber(dir.named['y'], actor.y);
        if (dir.named['dx'] !== undefined) actor.dx = asNumber(dir.named['dx'], actor.dx);
        if (dir.named['dy'] !== undefined) actor.dy = asNumber(dir.named['dy'], actor.dy);
        const at = asString(dir.named['at']);
        if (at !== undefined) actor.at = at;
      }
      stage.actors[actorId] = actor;
    }
  }

  private applyTargetState(
    stage: StageState,
    directive: string,
    target: string,
    targetState: Record<string, ArgRuntimeValue>,
  ): void {
    if (directive === 'transition' || directive === 'wait') return;
    this.applyDirectiveToStage(stage, {
      name: directive,
      positional: target.length > 0 ? [target] : [],
      named: targetState,
    });
  }

  private buildChoiceViews(pending: readonly PendingChoiceInternal[]): ChoiceOptionView[] {
    return pending.map((opt, index) => {
      const text = this.resolveString(opt.stringId);
      return {
        index,
        stringId: opt.stringId,
        lineIdHash: opt.lineIdHash,
        text,
        markup: parseInlineMarkup(text),
      };
    });
  }

  private executeNextInstruction(
    ch: ChannelRuntime,
    skipMode: SkipMode,
    events: RunnerEvent[],
  ): void {
    if (ch.pc >= this.pbc.code.byteLength) {
      ch.waitMode = 'ended';
      events.push({ type: 'scene_ended', channelId: ch.id, scene: ch.sceneName });
      return;
    }

    const r = new BinaryReader(this.pbc.code, ch.pc);
    const op = r.readU8();

    switch (op) {
      case PbcOp.Nop: {
        ch.pc = r.offset;
        return;
      }

      case PbcOp.PageBreak: {
        ch.pc = r.offset;
        events.push({ type: 'page_break', channelId: ch.id });
        return;
      }

      case PbcOp.Say: {
        const lineIndex = r.readU32();
        ch.pc = r.offset;
        const meta: PbcLineEntry | undefined = this.pbc.lines[lineIndex];
        if (!meta) return;

        const speaker = meta.speakerSym !== NO_SYM ? this.pbc.symbols[meta.speakerSym] : undefined;
        const face = meta.faceSym !== NO_SYM ? this.pbc.symbols[meta.faceSym] : undefined;
        const voice = meta.voiceSym !== NO_SYM ? this.pbc.symbols[meta.voiceSym] : undefined;
        const displayName =
          meta.displayNameStringId !== 0 ? this.resolveString(meta.displayNameStringId) : undefined;
        const rawText = this.resolveString(meta.stringId);
        const markup = parseInlineMarkup(rawText);

        // Apply speaker's expression header (e.g. `アリス(shy) "？？？":`) immediately to stage
        if (speaker !== undefined && face !== undefined) {
          this.applyDirectiveToStage(ch.stage, {
            name: 'face',
            positional: [speaker, face],
            named: {},
          });
        }

        const utterance: ActiveUtterance = {
          lineIndex,
          stringId: meta.stringId,
          lineIdHash: meta.lineIdHash,
          ...(speaker !== undefined ? { speaker } : {}),
          ...(displayName !== undefined ? { displayName } : {}),
          ...(face !== undefined ? { face } : {}),
          ...(voice !== undefined ? { voice } : {}),
          rawText,
          markup,
          visibleChars: 0,
          fullyRevealed: markup.plainLength === 0,
          waitingForMidClick: false,
          nextWaitIdx: 0,
          firedCueIndices: [],
          autoElapsed: 0,
        };

        ch.utterance = utterance;
        ch.waitMode = 'utterance';
        events.push({ type: 'utterance', channelId: ch.id, utterance });

        // Fire any charIndex === 0 inline cues immediately
        this.firePendingInlineCues(ch, utterance, skipMode !== 'none', events);
        return;
      }

      case PbcOp.ChoiceBegin: {
        r.readU16(); // count
        ch.pendingChoices = [];
        ch.pc = r.offset;
        return;
      }

      case PbcOp.ChoiceOption: {
        const stringId = r.readU32();
        const lineIdHash = r.readU32();
        const targetPc = r.readU32();
        ch.pendingChoices.push({ stringId, lineIdHash, targetPc });
        ch.pc = r.offset;
        return;
      }

      case PbcOp.ChoiceWait: {
        ch.pc = r.offset;
        ch.waitMode = 'choice';
        events.push({
          type: 'choices',
          channelId: ch.id,
          options: this.buildChoiceViews(ch.pendingChoices),
        });
        return;
      }

      case PbcOp.Jump: {
        ch.pc = r.readU32();
        return;
      }

      case PbcOp.JumpIfFalse: {
        const targetPc = r.readU32();
        const cond = ch.evalStack.pop();
        ch.pc = asBool(cond) ? r.offset : targetPc;
        return;
      }

      case PbcOp.CallLocalProc: {
        const procIdx = r.readU16();
        const rawArgs = r.readArgs();
        const returnPc = r.offset;
        const proc = this.pbc.procs[procIdx];
        if (!proc) {
          ch.pc = returnPc;
          return;
        }
        const { positional, named } = this.resolveArgs(ch, rawArgs);
        const locals: ArgRuntimeValue[] = new Array(proc.params.length);
        for (let i = 0; i < proc.params.length; i++) {
          const param = proc.params[i]!;
          const paramName = this.pbc.symbols[param.nameSym]!;
          if (named[paramName] !== undefined) {
            locals[i] = named[paramName]!;
          } else if (i < positional.length) {
            locals[i] = positional[i]!;
          } else {
            locals[i] = this.resolveConstValue(ch, param.defaultValue);
          }
        }
        ch.callStack.push({ kind: 'proc', returnPc, locals });
        ch.pc = proc.pc;
        return;
      }

      case PbcOp.Ret: {
        const frame = ch.callStack.pop();
        if (frame) {
          ch.pc = frame.returnPc;
        } else {
          ch.pc = r.offset;
        }
        return;
      }

      case PbcOp.CallHostProc: {
        const procId = r.readU16();
        const rawArgs = r.readArgs();
        const pushResult = r.readU8() !== 0;
        ch.pc = r.offset;

        const name = this.importNamesById.get(procId) ?? `proc#${procId}`;
        const { positional, named } = this.resolveArgs(ch, rawArgs);
        const handler = this.hostProcsById.get(procId) ?? this.hostProcsByName.get(name);
        const rawRes = handler
          ? handler({ channelId: ch.id, procId, name, positional, named })
          : null;
        const result: ArgRuntimeValue = rawRes === undefined ? null : rawRes;

        if (pushResult) {
          ch.evalStack.push(result);
        }
        events.push({
          type: 'host_proc',
          channelId: ch.id,
          procId,
          name,
          positional,
          named,
          result,
        });
        return;
      }

      case PbcOp.Directive: {
        const nameSym = r.readU32();
        const rawArgs = r.readArgs();
        ch.pc = r.offset;

        const name = this.pbc.symbols[nameSym]!;
        const { positional, named } = this.resolveArgs(ch, rawArgs);
        const resolved: ResolvedDirective = { name, positional, named };

        if (ch.inTransition) {
          ch.stagedDirectives.push(resolved);
          return;
        }

        const duration =
          name === 'wait'
            ? asNumber(positional[0] ?? named['duration'], 0)
            : asNumber(named['duration'], 0);
        const isAsync =
          asBool(named['async']) ||
          positional.some((p) => p === 'async');
        const unskippable =
          asBool(named['unskippable']) ||
          positional.some((p) => p === 'unskippable');

        if (duration > 0) {
          const target = asString(positional[0]) ?? '';
          const shouldSnap = skipMode !== 'none' && !unskippable;
          if (shouldSnap) {
            this.applyDirectiveToStage(ch.stage, resolved);
            events.push({ type: 'directive', channelId: ch.id, directive: resolved, snapped: true });
            return;
          }

          const tween: ActiveTween = {
            id: this.nextTweenId++,
            channelId: ch.id,
            directive: name,
            target,
            targetState: { ...named },
            elapsed: 0,
            duration,
            async: isAsync,
            unskippable,
            parallelGroup: ch.inParallel ? ch.activeParallelGroup : 0,
          };
          ch.activeTweens.push(tween);
          events.push({ type: 'directive', channelId: ch.id, directive: resolved, snapped: false });
          events.push({ type: 'tween_started', channelId: ch.id, tween });

          if (!isAsync && !ch.inParallel) {
            ch.blockingTweenId = tween.id;
            ch.waitMode = 'tween';
          }
          return;
        }

        // Instant directive
        this.applyDirectiveToStage(ch.stage, resolved);
        events.push({
          type: 'directive',
          channelId: ch.id,
          directive: resolved,
          snapped: skipMode !== 'none',
        });
        return;
      }

      case PbcOp.TransitionBegin: {
        const rawArgs = r.readArgs();
        ch.pc = r.offset;
        const { positional, named } = this.resolveArgs(ch, rawArgs);
        ch.inTransition = true;
        ch.transitionArgs = { name: 'transition', positional, named };
        ch.stagedDirectives = [];
        return;
      }

      case PbcOp.TransitionEnd: {
        ch.pc = r.offset;
        const args = ch.transitionArgs ?? { name: 'transition', positional: [], named: {} };
        const staged = ch.stagedDirectives;
        ch.inTransition = false;
        ch.transitionArgs = null;
        ch.stagedDirectives = [];

        // Commit all staged directives to off-screen target stage state
        for (const dir of staged) {
          this.applyDirectiveToStage(ch.stage, dir);
        }

        const duration = asNumber(args.named['duration'], 0);
        const unskippable = asBool(args.named['unskippable']);
        const snapped = skipMode !== 'none' && !unskippable;

        events.push({
          type: 'transition',
          channelId: ch.id,
          args,
          staged,
          snapped,
        });

        if (duration > 0 && !snapped) {
          const tween: ActiveTween = {
            id: this.nextTweenId++,
            channelId: ch.id,
            directive: 'transition',
            target: '',
            targetState: { ...args.named },
            elapsed: 0,
            duration,
            async: asBool(args.named['async']),
            unskippable,
            parallelGroup: ch.inParallel ? ch.activeParallelGroup : 0,
          };
          ch.activeTweens.push(tween);
          events.push({ type: 'tween_started', channelId: ch.id, tween });
          if (!tween.async && !ch.inParallel) {
            ch.blockingTweenId = tween.id;
            ch.waitMode = 'tween';
          }
        }
        return;
      }

      case PbcOp.ParallelBegin: {
        ch.pc = r.offset;
        ch.inParallel = true;
        ch.activeParallelGroup = this.nextParallelGroup++;
        return;
      }

      case PbcOp.ParallelEnd: {
        ch.pc = r.offset;
        ch.inParallel = false;
        const hasPending = ch.activeTweens.some(
          (t) => t.parallelGroup === ch.activeParallelGroup && !t.async,
        );
        if (hasPending) {
          ch.waitMode = 'parallel';
        } else {
          ch.activeParallelGroup = 0;
        }
        return;
      }

      case PbcOp.GotoScene: {
        const sceneSym = r.readU32();
        const sceneName = this.pbc.symbols[sceneSym] ?? '';
        const sceneIdx = this.scenesByName.get(sceneName);
        if (sceneIdx === undefined) {
          throw new Error(`@goto target scene not found: "${sceneName}"`);
        }
        const scene = this.pbc.scenes[sceneIdx]!;
        ch.sceneName = sceneName;
        ch.pc = scene.pc;
        ch.callStack = [];
        ch.evalStack = [];
        ch.pendingChoices = [];
        const title = this.resolveSceneTitle(sceneName);
        events.push({
          type: 'scene_started',
          channelId: ch.id,
          scene: sceneName,
          ...(title !== undefined ? { title } : {}),
        });
        return;
      }

      case PbcOp.EndScene: {
        ch.pc = r.offset;
        ch.waitMode = 'ended';
        events.push({ type: 'scene_ended', channelId: ch.id, scene: ch.sceneName });
        return;
      }

      case PbcOp.PushConst: {
        const val = r.readConstValue();
        ch.pc = r.offset;
        ch.evalStack.push(this.resolveConstValue(ch, val));
        return;
      }

      case PbcOp.LoadParam: {
        const slot = r.readU16();
        ch.pc = r.offset;
        const top = ch.callStack[ch.callStack.length - 1];
        ch.evalStack.push(top?.locals[slot] ?? null);
        return;
      }

      case PbcOp.UnaryOp: {
        const uop = r.readU8();
        ch.pc = r.offset;
        const operand = ch.evalStack.pop();
        if (uop === PbcUnaryOp.Not) {
          ch.evalStack.push(!asBool(operand));
        } else {
          ch.evalStack.push(-asNumber(operand, 0));
        }
        return;
      }

      case PbcOp.BinaryOp: {
        const bop = r.readU8();
        ch.pc = r.offset;
        const right = ch.evalStack.pop() ?? null;
        const left = ch.evalStack.pop() ?? null;
        let res = false;
        if (bop === PbcBinaryOp.And) res = asBool(left) && asBool(right);
        else if (bop === PbcBinaryOp.Or) res = asBool(left) || asBool(right);
        else if (bop === PbcBinaryOp.Eq) res = left === right;
        else if (bop === PbcBinaryOp.Neq) res = left !== right;
        else if (bop === PbcBinaryOp.Lt) res = asNumber(left) < asNumber(right);
        else if (bop === PbcBinaryOp.Le) res = asNumber(left) <= asNumber(right);
        else if (bop === PbcBinaryOp.Gt) res = asNumber(left) > asNumber(right);
        else if (bop === PbcBinaryOp.Ge) res = asNumber(left) >= asNumber(right);
        ch.evalStack.push(res);
        return;
      }

      default:
        throw new Error(`Unknown .pbc opcode: ${op} at pc=${ch.pc}`);
    }
  }

  /**
   * Serializes the full VM state (channels, call stacks, stage state, active tweens, read lines)
   * into a compact binary snapshot (`PLVM` v1) for mid-dialogue clean saves and Backlog Jump.
   */
  serialize(): Uint8Array {
    const w = new BinaryWriter(512);
    w.writeU8(0x50); // 'P'
    w.writeU8(0x4c); // 'L'
    w.writeU8(0x56); // 'V'
    w.writeU8(0x4d); // 'M'
    w.writeU16(VM_STATE_VERSION);
    w.writeU32(this.nextTweenId);
    w.writeU32(this.nextParallelGroup);

    w.writeU32(this.readLines.size);
    for (const h of this.readLines) {
      w.writeU32(h);
    }

    w.writeU32(this.channels.size);
    for (const ch of this.channels.values()) {
      w.writeString(ch.id);
      w.writeString(ch.sceneName);
      w.writeU32(ch.pc);
      w.writeString(ch.waitMode);
      w.writeU32(ch.blockingTweenId);
      w.writeU32(ch.activeParallelGroup);
      w.writeU8(ch.inParallel ? 1 : 0);

      w.writeU16(ch.callStack.length);
      for (const frame of ch.callStack) {
        w.writeU8(frame.kind === 'proc' ? 0 : 1);
        w.writeU32(frame.returnPc);
        w.writeU16(frame.locals.length);
        for (const loc of frame.locals) {
          writeRuntimeVal(w, loc);
        }
      }

      if (ch.utterance) {
        w.writeU8(1);
        w.writeU32(ch.utterance.lineIndex);
        w.writeF64(ch.utterance.visibleChars);
        w.writeU8(ch.utterance.fullyRevealed ? 1 : 0);
        w.writeU8(ch.utterance.waitingForMidClick ? 1 : 0);
        w.writeU16(ch.utterance.nextWaitIdx);
        w.writeF64(ch.utterance.autoElapsed);
        w.writeU16(ch.utterance.firedCueIndices.length);
        for (const ci of ch.utterance.firedCueIndices) {
          w.writeU16(ci);
        }
      } else {
        w.writeU8(0);
      }

      w.writeU16(ch.pendingChoices.length);
      for (const opt of ch.pendingChoices) {
        w.writeU32(opt.stringId);
        w.writeU32(opt.lineIdHash);
        w.writeU32(opt.targetPc);
      }

      w.writeString(ch.stage.background ?? '');
      w.writeString(ch.stage.bgm ?? '');
      w.writeString(ch.stage.bgs ?? '');
      const actors = Object.values(ch.stage.actors);
      w.writeU16(actors.length);
      for (const actor of actors) {
        w.writeString(actor.id);
        w.writeU8(actor.visible ? 1 : 0);
        w.writeString(actor.pose ?? '');
        w.writeString(actor.face ?? '');
        w.writeString(actor.at ?? '');
        w.writeF64(actor.x);
        w.writeF64(actor.y);
        w.writeF64(actor.dx);
        w.writeF64(actor.dy);
      }

      w.writeU16(ch.activeTweens.length);
      for (const tw of ch.activeTweens) {
        w.writeU32(tw.id);
        w.writeString(tw.directive);
        w.writeString(tw.target);
        w.writeF64(tw.elapsed);
        w.writeF64(tw.duration);
        w.writeU8(tw.async ? 1 : 0);
        w.writeU8(tw.unskippable ? 1 : 0);
        w.writeU32(tw.parallelGroup);
        const entries = Object.entries(tw.targetState);
        w.writeU16(entries.length);
        for (const [k, v] of entries) {
          w.writeString(k);
          writeRuntimeVal(w, v);
        }
      }
    }

    return w.toUint8Array();
  }

  /**
   * Restores the VM state from a binary snapshot produced by `serialize()`.
   */
  deserialize(bytes: Uint8Array): void {
    const r = new BinaryReader(bytes);
    const magic = r.readU32();
    if (magic !== VM_STATE_MAGIC) {
      throw new Error(`Invalid VM snapshot magic: 0x${magic.toString(16)}`);
    }
    const version = r.readU16();
    if (version !== VM_STATE_VERSION) {
      throw new Error(`Unsupported VM snapshot version: ${version}`);
    }

    this.nextTweenId = r.readU32();
    this.nextParallelGroup = r.readU32();

    this.readLines.clear();
    const readCount = r.readU32();
    for (let i = 0; i < readCount; i++) {
      this.readLines.add(r.readU32());
    }

    this.channels.clear();
    const chCount = r.readU32();
    for (let c = 0; c < chCount; c++) {
      const id = r.readString();
      const sceneName = r.readString();
      const pc = r.readU32();
      const waitMode = r.readString() as ChannelWaitMode;
      const blockingTweenId = r.readU32();
      const activeParallelGroup = r.readU32();
      const inParallel = r.readU8() !== 0;

      const callStackLen = r.readU16();
      const callStack: CallFrame[] = new Array(callStackLen);
      for (let i = 0; i < callStackLen; i++) {
        const kind = r.readU8() === 0 ? 'proc' : 'cue';
        const returnPc = r.readU32();
        const localsLen = r.readU16();
        const locals: ArgRuntimeValue[] = new Array(localsLen);
        for (let j = 0; j < localsLen; j++) {
          locals[j] = readRuntimeVal(r);
        }
        callStack[i] = { kind, returnPc, locals };
      }

      let utterance: ActiveUtterance | null = null;
      if (r.readU8() === 1) {
        const lineIndex = r.readU32();
        const visibleChars = r.readF64();
        const fullyRevealed = r.readU8() !== 0;
        const waitingForMidClick = r.readU8() !== 0;
        const nextWaitIdx = r.readU16();
        const autoElapsed = r.readF64();
        const firedLen = r.readU16();
        const firedCueIndices: number[] = new Array(firedLen);
        for (let i = 0; i < firedLen; i++) {
          firedCueIndices[i] = r.readU16();
        }
        const meta = this.pbc.lines[lineIndex];
        if (meta) {
          const speaker = meta.speakerSym !== NO_SYM ? this.pbc.symbols[meta.speakerSym] : undefined;
          const face = meta.faceSym !== NO_SYM ? this.pbc.symbols[meta.faceSym] : undefined;
          const voice = meta.voiceSym !== NO_SYM ? this.pbc.symbols[meta.voiceSym] : undefined;
          const displayName =
            meta.displayNameStringId !== 0 ? this.resolveString(meta.displayNameStringId) : undefined;
          const rawText = this.resolveString(meta.stringId);
          utterance = {
            lineIndex,
            stringId: meta.stringId,
            lineIdHash: meta.lineIdHash,
            ...(speaker !== undefined ? { speaker } : {}),
            ...(displayName !== undefined ? { displayName } : {}),
            ...(face !== undefined ? { face } : {}),
            ...(voice !== undefined ? { voice } : {}),
            rawText,
            markup: parseInlineMarkup(rawText),
            visibleChars,
            fullyRevealed,
            waitingForMidClick,
            nextWaitIdx,
            firedCueIndices,
            autoElapsed,
          };
        }
      }

      const choiceLen = r.readU16();
      const pendingChoices: PendingChoiceInternal[] = new Array(choiceLen);
      for (let i = 0; i < choiceLen; i++) {
        pendingChoices[i] = {
          stringId: r.readU32(),
          lineIdHash: r.readU32(),
          targetPc: r.readU32(),
        };
      }

      const bg = r.readString();
      const bgm = r.readString();
      const bgs = r.readString();
      const actorCount = r.readU16();
      const actors: Record<string, ActorStageState> = {};
      for (let i = 0; i < actorCount; i++) {
        const actorId = r.readString();
        const visible = r.readU8() !== 0;
        const pose = r.readString();
        const face = r.readString();
        const at = r.readString();
        const x = r.readF64();
        const y = r.readF64();
        const dx = r.readF64();
        const dy = r.readF64();
        actors[actorId] = {
          id: actorId,
          visible,
          ...(pose.length > 0 ? { pose } : {}),
          ...(face.length > 0 ? { face } : {}),
          ...(at.length > 0 ? { at } : {}),
          x,
          y,
          dx,
          dy,
        };
      }

      const tweenCount = r.readU16();
      const activeTweens: ActiveTween[] = new Array(tweenCount);
      for (let i = 0; i < tweenCount; i++) {
        const twId = r.readU32();
        const directive = r.readString();
        const target = r.readString();
        const elapsed = r.readF64();
        const duration = r.readF64();
        const isAsync = r.readU8() !== 0;
        const unskippable = r.readU8() !== 0;
        const parallelGroup = r.readU32();
        const kvLen = r.readU16();
        const targetState: Record<string, ArgRuntimeValue> = {};
        for (let j = 0; j < kvLen; j++) {
          const k = r.readString();
          targetState[k] = readRuntimeVal(r);
        }
        activeTweens[i] = {
          id: twId,
          channelId: id,
          directive,
          target,
          targetState,
          elapsed,
          duration,
          async: isAsync,
          unskippable,
          parallelGroup,
        };
      }

      this.channels.set(id, {
        id,
        sceneName,
        pc,
        waitMode,
        callStack,
        evalStack: [],
        utterance,
        pendingChoices,
        inTransition: false,
        transitionArgs: null,
        stagedDirectives: [],
        inParallel,
        activeParallelGroup,
        blockingTweenId,
        stage: {
          ...(bg.length > 0 ? { background: bg } : {}),
          ...(bgm.length > 0 ? { bgm } : {}),
          ...(bgs.length > 0 ? { bgs } : {}),
          actors,
        },
        activeTweens,
      });
    }
  }
}

function writeRuntimeVal(w: BinaryWriter, v: ArgRuntimeValue): void {
  if (v === null) {
    w.writeU8(0);
  } else if (typeof v === 'boolean') {
    w.writeU8(1);
    w.writeU8(v ? 1 : 0);
  } else if (typeof v === 'number') {
    w.writeU8(2);
    w.writeF64(v);
  } else {
    w.writeU8(3);
    w.writeString(v);
  }
}

function readRuntimeVal(r: BinaryReader): ArgRuntimeValue {
  const tag = r.readU8();
  if (tag === 1) return r.readU8() !== 0;
  if (tag === 2) return r.readF64();
  if (tag === 3) return r.readString();
  return null;
}

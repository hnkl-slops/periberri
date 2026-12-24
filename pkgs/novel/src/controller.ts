/**
 * `NovelController` bridging `@periberri/dialogue`'s `DialogueRunner` with `@periberri/core`'s
 * `WorldStore` schemas, utterance-head `CheckpointRingBuffer`, ADV/NVL buffering,
 * read-skip/force-skip, voice-aware auto-advance, and structural audio callbacks.
 */

import type { EntityId, WorldStore } from '@periberri/core';
import {
  parseInlineMarkup,
  type ActiveUtterance,
  type ChoiceOptionView,
  type CompilePbtalkResult,
  type DialogueRunner,
  type RunnerEvent,
  type RunnerInputEvents,
  type SkipMode as RunnerSkipMode,
  type StageState,
  type SceneNameArgument,
} from '@periberri/dialogue';
import {
  CheckpointRingBuffer,
  jumpToBacklogEntry as jumpToBacklogEntryUtil,
  loadCleanSlot as loadCleanSlotUtil,
  saveCleanSlot as saveCleanSlotUtil,
  type CleanSaveRecord,
  type DecodedCleanSave,
  type SaveSlotMeta,
  type UtteranceCheckpoint,
} from './checkpoints.ts';
import {
  BacklogTable,
  DialogueConfig,
  NovelStageTable,
  SpeechChannelTable,
  decodeNvlParagraphs,
  encodeNvlParagraphs,
  markProfileLineRead,
  syncReadLinesToRunner,
  type DialogueMode,
  type DialoguePresentation,
  type NovelSkipMode,
  type SerializedChoiceOption,
} from './schemas.ts';

/**
 * Clean structural audio sink interface so `@periberri/audio` (or headless test doubles)
 * integrate without coupling to uncreated internal package files.
 */
export interface NovelAudioSink {
  playBgm?(assetId: string, volume?: number): void;
  stopBgm?(): void;
  playBgs?(assetId: string, volume?: number): void;
  stopBgs?(): void;
  playSe?(assetId: string, volume?: number): void;
  playVoice?(channelId: string, speakerId: string, voiceAsset: string): void;
  getVoiceRemaining?(channelId: string): number;
}

export interface NovelControllerConfig {
  readonly store: WorldStore;
  readonly runner: DialogueRunner;
  readonly defaultChannelId?: string;
  readonly checkpointCapacity?: number;
  readonly audio?: NovelAudioSink;
  /** Optional lookup from `lineIdHash` to human-readable `#id:` label. */
  readonly lineIdByHash?: ReadonlyMap<number, string>;
  /** Optional lookup from scene name to default chapter title. */
  readonly sceneTitles?: ReadonlyMap<string, string>;
  /** Optional names to show for speaker IDs. A line's own display name comes first, and an ID without a name shows as it is. */
  readonly speakerNames?: ReadonlyMap<string, string>;
  /** Optional callback fired on inline `[!cue]` triggers. */
  readonly onCueFired?: (channelId: string, cueName: string, charIndex: number) => void;
}

export interface NovelStepInput {
  readonly advance?: boolean;
  readonly advanceChannels?: readonly string[];
  readonly skipMode?: NovelSkipMode;
  readonly autoMode?: boolean;
  readonly voiceRemainingByChannel?: Record<string, number>;
}

function toRunnerSkipMode(mode: NovelSkipMode): RunnerSkipMode {
  return mode === 'off' ? 'none' : mode;
}

/**
 * Extracts `lineIdByHash` and `sceneTitles` maps from a `compilePbtalk()` result
 * for passing straight into `NovelController` or `startSceneReplay`.
 */
export function extractNovelMetadata(compiled: CompilePbtalkResult): {
  readonly lineIdByHash: Map<number, string>;
  readonly sceneTitles: Map<string, string>;
} {
  const lineIdByHash = new Map<number, string>();
  const sceneTitles = new Map<string, string>();
  for (let i = 0; i < compiled.lines.length; i++) {
    const line = compiled.lines[i]!;
    if (line.kind === 'scene_title') {
      sceneTitles.set(line.scene, line.text);
    } else if (line.kind === 'utterance' || line.kind === 'choice') {
      lineIdByHash.set(line.stringId >>> 0, line.id);
    }
  }
  return { lineIdByHash, sceneTitles };
}

function serializeChoices(options: readonly ChoiceOptionView[]): string {
  const serialized: SerializedChoiceOption[] = options.map((o) => ({
    index: o.index,
    text: o.markup.plainText,
    lineIdHash: o.lineIdHash,
  }));
  return JSON.stringify(serialized);
}

export class NovelController {
  readonly store: WorldStore;
  readonly runner: DialogueRunner;
  readonly checkpoints: CheckpointRingBuffer;
  readonly defaultChannelId: string;

  private readonly audio?: NovelAudioSink;
  private readonly lineIdByHash: ReadonlyMap<number, string>;
  private readonly sceneTitles: ReadonlyMap<string, string>;
  private readonly speakerNames: ReadonlyMap<string, string>;
  private readonly onCueFired?: (channelId: string, cueName: string, charIndex: number) => void;
  private readonly trackedChannels = new Set<string>();
  private nextBacklogSeq = 1;

  constructor(config: NovelControllerConfig) {
    this.store = config.store;
    this.runner = config.runner;
    this.defaultChannelId = config.defaultChannelId ?? 'main';
    this.checkpoints = new CheckpointRingBuffer(config.checkpointCapacity ?? 64);
    this.audio = config.audio;
    this.lineIdByHash = config.lineIdByHash ?? new Map();
    this.sceneTitles = config.sceneTitles ?? new Map();
    this.speakerNames = config.speakerNames ?? new Map();
    this.onCueFired = config.onCueFired;

    // Ensure session/profile schemas are initialized and sync read history to runner
    this.store.resource(DialogueConfig);
    this.store.table(SpeechChannelTable);
    this.store.table(NovelStageTable);
    this.store.table(BacklogTable);
    syncReadLinesToRunner(this.store, this.runner);
    this.recomputeNextBacklogSeq();
  }

  private recomputeNextBacklogSeq(): void {
    const tbl = this.store.table(BacklogTable);
    let maxSeq = 0;
    const seqCol = tbl.columns.seq;
    for (let i = 0; i < tbl.count; i++) {
      const s = seqCol[i]!;
      if (s > maxSeq) maxSeq = s;
    }
    this.nextBacklogSeq = maxSeq + 1;
  }

  setMode(mode: DialogueMode): void {
    this.store.resource(DialogueConfig).set({ mode });
  }

  setPresentation(presentation: DialoguePresentation): void {
    this.store.resource(DialogueConfig).set({ presentation });
  }

  setAutoMode(autoMode: boolean): void {
    this.store.resource(DialogueConfig).set({ autoMode });
  }

  setSkipMode(skipMode: NovelSkipMode): void {
    this.store.resource(DialogueConfig).set({ skipMode });
  }

  setChapterTitle(title: string): void {
    this.store.resource(DialogueConfig).set({ currentChapterTitle: title });
  }

  startScene<Name extends string>(
    sceneName: SceneNameArgument<Name>,
    options?: { readonly channelId?: string; readonly chapterTitle?: string },
  ): void {
    const channelId = options?.channelId ?? this.defaultChannelId;
    this.trackedChannels.add(channelId);
    this.runner.startScene(channelId, sceneName);

    const title = options?.chapterTitle ?? this.runner.resolveSceneTitle(sceneName) ?? this.sceneTitles.get(sceneName);
    if (title !== undefined) {
      this.store.resource(DialogueConfig).set({ currentChapterTitle: title });
    }

    const entity = this.ensureSpeechChannelRow(channelId);
    this.store.table(SpeechChannelTable).set(entity, {
      sceneName,
      hasChoices: false,
      choicesJson: '',
    });
  }

  advance(channelId = this.defaultChannelId): RunnerEvent[] {
    return this.step(0, { advanceChannels: [channelId] });
  }

  selectChoice(index: number, channelId = this.defaultChannelId): void {
    this.runner.selectChoice(channelId, index);
    const entity = this.ensureSpeechChannelRow(channelId);
    this.store.table(SpeechChannelTable).set(entity, {
      hasChoices: false,
      choicesJson: '',
    });
  }

  step(dt: number, input?: NovelStepInput): RunnerEvent[] {
    const config = this.store.resource(DialogueConfig).get();
    const effectiveSkip: NovelSkipMode =
      input?.skipMode ?? (config.skipMode as NovelSkipMode) ?? 'off';
    const effectiveAuto = input?.autoMode ?? config.autoMode;

    const voiceRemainingByChannel: Record<string, number> = {
      ...(input?.voiceRemainingByChannel ?? {}),
    };
    if (this.audio?.getVoiceRemaining) {
      for (const chId of this.trackedChannels) {
        if (voiceRemainingByChannel[chId] === undefined) {
          voiceRemainingByChannel[chId] = this.audio.getVoiceRemaining(chId);
        }
      }
    }

    const runnerInput: RunnerInputEvents = {
      advanceAll: input?.advance ?? false,
      ...(input?.advanceChannels ? { advanceChannels: input.advanceChannels } : {}),
      skipMode: toRunnerSkipMode(effectiveSkip),
      autoMode: effectiveAuto,
      voiceRemainingByChannel,
    };

    const result = this.runner.step(dt, runnerInput);
    for (let i = 0; i < result.events.length; i++) {
      this.handleRunnerEvent(result.events[i]!);
    }

    // Sync live typewriter progress, read lines, and active transition progress
    this.syncLiveChannelStates();

    return result.events;
  }

  private handleRunnerEvent(ev: RunnerEvent): void {
    this.trackedChannels.add(ev.channelId);

    switch (ev.type) {
      case 'scene_started': {
        if (ev.title !== undefined) {
          this.store.resource(DialogueConfig).set({ currentChapterTitle: ev.title });
        } else {
          const mapped = this.sceneTitles.get(ev.scene);
          if (mapped !== undefined) {
            this.store.resource(DialogueConfig).set({ currentChapterTitle: mapped });
          }
        }
        const entity = this.ensureSpeechChannelRow(ev.channelId);
        this.store.table(SpeechChannelTable).set(entity, { sceneName: ev.scene });
        break;
      }

      case 'page_break': {
        const entity = this.ensureSpeechChannelRow(ev.channelId);
        this.store.table(SpeechChannelTable).set(entity, { nvlBuffer: '' });
        break;
      }

      case 'utterance': {
        this.handleUtteranceEvent(ev.channelId, ev.utterance);
        break;
      }

      case 'choices': {
        this.handleChoicesEvent(ev.channelId, ev.options);
        break;
      }

      case 'directive': {
        const chState = this.runner.getChannelState(ev.channelId);
        if (chState) {
          this.syncStageToTable(ev.channelId, chState.stage);
        }
        const dir = ev.directive;
        if (dir.name === 'bgm') {
          const id = typeof dir.positional[0] === 'string' ? dir.positional[0] : '';
          const vol = typeof dir.named['volume'] === 'number' ? dir.named['volume'] : undefined;
          if (id === 'stop' || id === 'none' || id === '') {
            this.audio?.stopBgm?.();
          } else {
            this.audio?.playBgm?.(id, vol);
          }
        } else if (dir.name === 'bgs') {
          const id = typeof dir.positional[0] === 'string' ? dir.positional[0] : '';
          const vol = typeof dir.named['volume'] === 'number' ? dir.named['volume'] : undefined;
          if (id === 'stop' || id === 'none' || id === '') {
            this.audio?.stopBgs?.();
          } else {
            this.audio?.playBgs?.(id, vol);
          }
        } else if (dir.name === 'se') {
          const id = typeof dir.positional[0] === 'string' ? dir.positional[0] : '';
          const vol = typeof dir.named['volume'] === 'number' ? dir.named['volume'] : undefined;
          if (id) this.audio?.playSe?.(id, vol);
        }
        break;
      }

      case 'transition': {
        const chState = this.runner.getChannelState(ev.channelId);
        if (chState) {
          this.syncStageToTable(ev.channelId, chState.stage);
        }
        const rule =
          typeof ev.args.named['rule'] === 'string'
            ? ev.args.named['rule']
            : typeof ev.args.positional[0] === 'string'
              ? ev.args.positional[0]
              : 'fade';
        const duration = typeof ev.args.named['duration'] === 'number' ? ev.args.named['duration'] : 0;
        const active = duration > 0 && !ev.snapped;
        const stageEntity = this.ensureStageRow(ev.channelId);
        this.store.table(NovelStageTable).set(stageEntity, {
          transitionRule: rule,
          transitionActive: active,
          transitionProgress: active ? 0 : 1,
        });
        break;
      }

      case 'tween_finished': {
        const chState = this.runner.getChannelState(ev.channelId);
        if (chState) {
          this.syncStageToTable(ev.channelId, chState.stage);
        }
        if (ev.tween.directive === 'transition') {
          const stageEntity = this.ensureStageRow(ev.channelId);
          this.store.table(NovelStageTable).set(stageEntity, {
            transitionActive: false,
            transitionProgress: 1,
          });
        }
        break;
      }

      case 'cue_fired': {
        this.onCueFired?.(ev.channelId, ev.cueName, ev.charIndex);
        break;
      }

      case 'scene_ended':
      case 'tween_started':
      case 'host_proc':
        break;
    }
  }

  private handleUtteranceEvent(channelId: string, u: ActiveUtterance): void {
    const config = this.store.resource(DialogueConfig).get();
    const mode = config.mode as DialogueMode;
    const lineId = this.lineIdByHash.get(u.lineIdHash) ?? `line_${u.lineIdHash.toString(16)}`;
    const speakerId = u.speaker ?? '';
    const displayName = this.nameSpeaker(speakerId, u.displayName);
    const face = u.face ?? '';
    const voiceAsset =
      u.voice === 'none'
        ? ''
        : u.voice ?? (speakerId.length > 0 ? `voices/${lineId}` : '');
    const plainText = u.markup.plainText;

    // 1. Update SpeechChannelTable (ADV replaces nvlBuffer, NVL appends until `---` page_break)
    const chEntity = this.ensureSpeechChannelRow(channelId);
    const chTable = this.store.table(SpeechChannelTable);
    const prevRow = chTable.get(chEntity);
    let nextNvlBuffer: string;
    if (mode === 'nvl') {
      const existingParagraphs = decodeNvlParagraphs(prevRow?.nvlBuffer ?? '');
      existingParagraphs.push(plainText);
      nextNvlBuffer = encodeNvlParagraphs(existingParagraphs);
    } else {
      nextNvlBuffer = encodeNvlParagraphs([plainText]);
    }

    const chState = this.runner.getChannelState(channelId);
    if (chState) {
      this.syncStageToTable(channelId, chState.stage);
      // Clear any lingering transition flag at clean utterance head if no active transition tween
      const hasActiveTransTween = chState.activeTweens.some((tw) => tw.directive === 'transition');
      if (!hasActiveTransTween) {
        const stageEntity = this.ensureStageRow(channelId);
        this.store.table(NovelStageTable).set(stageEntity, {
          transitionActive: false,
          transitionProgress: 1,
        });
      }
    }

    chTable.set(chEntity, {
      sceneName: chState?.sceneName ?? prevRow?.sceneName ?? '',
      lineId,
      lineIdHash: u.lineIdHash,
      speakerId,
      displayName,
      face,
      voiceAsset,
      plainText,
      rawText: u.rawText,
      visibleChars: u.visibleChars,
      fullyRevealed: u.fullyRevealed,
      waitingForClick: u.waitingForMidClick || u.fullyRevealed,
      nvlBuffer: nextNvlBuffer,
      hasChoices: false,
      choicesJson: '',
    });

    // 2. Append BacklogTable entry with predicted ring-buffer snapshotSlot
    const seq = this.nextBacklogSeq++;
    const snapshotSlot = this.checkpoints.peekNextSlotIndex();
    const logEntity = this.store.spawn();
    this.store.table(BacklogTable).insert(logEntity, {
      seq,
      channelId,
      lineId,
      lineIdHash: u.lineIdHash,
      speakerId,
      displayName,
      text: plainText,
      voiceAsset,
      snapshotSlot,
    });

    // 3. Capture clean utterance-head snapshot into ring buffer (WorldStore session + DialogueRunner)
    this.checkpoints.capture(this.store, this.runner, {
      seq,
      channelId,
      lineId,
      lineIdHash: u.lineIdHash,
      chapterTitle: config.currentChapterTitle,
      speakerName: displayName,
      previewText: plainText,
    });

    // 4. Trigger voice playback if audio sink is connected
    if (voiceAsset.length > 0) {
      this.audio?.playVoice?.(channelId, speakerId, voiceAsset);
    }
  }

  private handleChoicesEvent(channelId: string, options: readonly ChoiceOptionView[]): void {
    const chEntity = this.ensureSpeechChannelRow(channelId);
    this.store.table(SpeechChannelTable).set(chEntity, {
      hasChoices: true,
      choicesJson: serializeChoices(options),
    });
  }

  private nameSpeaker(speakerId: string, displayName: string | undefined): string {
    return displayName ?? this.speakerNames.get(speakerId) ?? speakerId;
  }

  /**
   * Writes the lines, the choices, the backlog and the title of the chapter into the store again,
   * in the language that the resolver of the runner has now.
   * Call it after that language changed, and after `loadCleanSlot` or `jumpToBacklogEntry`,
   * which bring back the texts of the language they were captured in.
   */
  reloadTexts(): void {
    this.runner.reloadTexts();

    const backlog = this.store.table(BacklogTable);
    const pageByChannel = new Map<string, string[]>();
    const entries = Array.from(backlog.entities.subarray(0, backlog.count))
      .map((entity) => ({ entity, row: backlog.get(entity)! }))
      .sort((a, b) => a.row.seq - b.row.seq);
    for (const { entity, row } of entries) {
      const line = this.runner.resolveLine(row.lineIdHash);
      const text = line ? parseInlineMarkup(line.text).plainText : row.text;
      if (line) backlog.set(entity, { text, displayName: this.nameSpeaker(row.speakerId, line.displayName) });
      const page = pageByChannel.get(row.channelId) ?? [];
      page.push(text);
      pageByChannel.set(row.channelId, page);
    }

    const channels = this.store.table(SpeechChannelTable);
    for (const entity of Array.from(channels.entities.subarray(0, channels.count))) {
      const { channelId, speakerId, nvlBuffer } = channels.get(entity)!;
      const state = this.runner.getChannelState(channelId);
      if (!state) continue;
      if (state.choices) channels.set(entity, { choicesJson: serializeChoices(state.choices) });
      if (state.utterance) {
        const { displayName, markup, rawText, visibleChars } = state.utterance;
        // The page holds the last lines of the backlog.
        const paragraphs = decodeNvlParagraphs(nvlBuffer).length;
        channels.set(entity, {
          displayName: this.nameSpeaker(speakerId, displayName),
          plainText: markup.plainText,
          rawText,
          visibleChars,
          nvlBuffer: paragraphs === 0 ? '' : encodeNvlParagraphs((pageByChannel.get(channelId) ?? []).slice(-paragraphs)),
        });
      }
      const title = channelId === this.defaultChannelId ? this.runner.resolveSceneTitle(state.sceneName) : undefined;
      if (title !== undefined) this.setChapterTitle(title);
    }
  }

  private syncLiveChannelStates(): void {
    const chTable = this.store.table(SpeechChannelTable);
    for (const channelId of this.trackedChannels) {
      const state = this.runner.getChannelState(channelId);
      if (!state) continue;

      const chEntity = this.ensureSpeechChannelRow(channelId);
      if (state.utterance) {
        const u = state.utterance;
        const waiting = u.waitingForMidClick || u.fullyRevealed;
        const cur = chTable.get(chEntity);
        if (
          !cur ||
          cur.visibleChars !== u.visibleChars ||
          cur.fullyRevealed !== u.fullyRevealed ||
          cur.waitingForClick !== waiting
        ) {
          chTable.set(chEntity, {
            visibleChars: u.visibleChars,
            fullyRevealed: u.fullyRevealed,
            waitingForClick: waiting,
          });
        }
      }

      // Sync active transition tween progress into NovelStageTable
      const transTween = state.activeTweens.find((tw) => tw.directive === 'transition');
      if (transTween && transTween.duration > 0) {
        const stageEntity = this.ensureStageRow(channelId);
        this.store.table(NovelStageTable).set(stageEntity, {
          transitionActive: true,
          transitionProgress: Math.min(1, transTween.elapsed / transTween.duration),
        });
      }
    }

    // Sync any newly read lines from runner into profile ReadLinesTable
    const readHashes = this.runner.getReadLines();
    for (let i = 0; i < readHashes.length; i++) {
      const hash = readHashes[i]!;
      const lineId = this.lineIdByHash.get(hash) ?? '';
      markProfileLineRead(this.store, hash, lineId);
    }
  }

  private ensureSpeechChannelRow(channelId: string): EntityId {
    const tbl = this.store.table(SpeechChannelTable);
    const col = tbl.columns.channelId;
    for (let i = 0; i < tbl.count; i++) {
      if (col[i] === channelId) return tbl.entities[i]!;
    }
    const entity = this.store.spawn();
    tbl.insert(entity, { channelId });
    return entity;
  }

  private ensureStageRow(channelId: string): EntityId {
    const tbl = this.store.table(NovelStageTable);
    const kindCol = tbl.columns.entryKind;
    const chCol = tbl.columns.channelId;
    for (let i = 0; i < tbl.count; i++) {
      if (kindCol[i] === 'stage' && chCol[i] === channelId) {
        return tbl.entities[i]!;
      }
    }
    const entity = this.store.spawn();
    tbl.insert(entity, { entryKind: 'stage', channelId });
    return entity;
  }

  private ensureActorRow(channelId: string, actorId: string): EntityId {
    const tbl = this.store.table(NovelStageTable);
    const kindCol = tbl.columns.entryKind;
    const chCol = tbl.columns.channelId;
    const actorCol = tbl.columns.actorId;
    for (let i = 0; i < tbl.count; i++) {
      if (kindCol[i] === 'actor' && chCol[i] === channelId && actorCol[i] === actorId) {
        return tbl.entities[i]!;
      }
    }
    const entity = this.store.spawn();
    tbl.insert(entity, { entryKind: 'actor', channelId, actorId });
    return entity;
  }

  private syncStageToTable(channelId: string, stage: StageState): void {
    const stageEntity = this.ensureStageRow(channelId);
    this.store.table(NovelStageTable).set(stageEntity, {
      background: stage.background ?? '',
      bgm: stage.bgm ?? '',
      bgs: stage.bgs ?? '',
    });

    const actorList = Object.values(stage.actors);
    for (let i = 0; i < actorList.length; i++) {
      const a = actorList[i]!;
      const actorEntity = this.ensureActorRow(channelId, a.id);
      this.store.table(NovelStageTable).set(actorEntity, {
        pose: a.pose ?? '',
        face: a.face ?? '',
        at: a.at ?? '',
        x: a.x,
        y: a.y,
        dx: a.dx,
        dy: a.dy,
        alpha: a.visible ? 1 : 0,
        visible: a.visible,
      });
    }
  }

  /**
   * Saves the latest clean utterance-head snapshot into a `.psav` `CleanSaveRecord`,
   * even if invoked during an active `@transition` wipe or screen shake.
   */
  saveCleanSlot(meta: SaveSlotMeta): CleanSaveRecord {
    return saveCleanSlotUtil(this.checkpoints, this.store, this.runner, meta);
  }

  /**
   * Loads a `.psav` clean save record into `WorldStore` (`session`) and `DialogueRunner`.
   */
  loadCleanSlot(recordOrBytes: CleanSaveRecord | Uint8Array): DecodedCleanSave {
    const decoded = loadCleanSlotUtil(recordOrBytes, this.store, this.runner);
    syncReadLinesToRunner(this.store, this.runner);
    this.recomputeNextBacklogSeq();
    return decoded;
  }

  /**
   * Time-travel rewinds `WorldStore` and `DialogueRunner` back to the exact utterance `seq`
   * captured in the ring buffer (restoring actors, BGM, choices, and session game flags).
   */
  jumpToBacklogEntry(seq: number): UtteranceCheckpoint | null {
    const cp = jumpToBacklogEntryUtil(seq, this.checkpoints, this.store, this.runner);
    if (!cp) return null;
    syncReadLinesToRunner(this.store, this.runner);
    this.recomputeNextBacklogSeq();
    return cp;
  }

  /**
   * Replays the voice line associated with backlog entry `seq` via the connected `NovelAudioSink`.
   */
  replayBacklogVoice(seq: number): boolean {
    const tbl = this.store.table(BacklogTable);
    const seqCol = tbl.columns.seq;
    for (let i = 0; i < tbl.count; i++) {
      if (seqCol[i] === seq) {
        const entity = tbl.entities[i]!;
        const row = tbl.get(entity);
        if (!row || !row.voiceAsset) return false;
        this.audio?.playVoice?.(row.channelId, row.speakerId, row.voiceAsset);
        return true;
      }
    }
    return false;
  }
}

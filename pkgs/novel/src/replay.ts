/**
 * Scene Replay Sandbox for `@periberri/novel`.
 *
 * Uses `baseStore.fork({ profileMode: 'clone' })` so playing a memory from the CG / Scene Gallery
 * never changes the `session` or `profile` state of the player's main playthrough.
 */

import type { WorldStore } from '@periberri/core';
import {
  DialogueRunner,
  type HostProcHandler,
  type LocaleResolver,
  type RunnerEvent,
  type SceneNameArgument,
} from '@periberri/dialogue';
import {
  NovelController,
  type NovelAudioSink,
  type NovelStepInput,
} from './controller.ts';
import {
  BacklogTable,
  DialogueConfig,
  NovelStageTable,
  SpeechChannelTable,
} from './schemas.ts';

export interface SceneReplayOptions {
  readonly channelId?: string;
  readonly localeResolver?: LocaleResolver;
  readonly fallbackStrings?: ReadonlyMap<number, string>;
  readonly hostProcs?: Record<string, HostProcHandler>;
  readonly hostProcsById?: ReadonlyMap<number, HostProcHandler>;
  readonly lineIdByHash?: ReadonlyMap<number, string>;
  readonly sceneTitles?: ReadonlyMap<string, string>;
  readonly speakerNames?: ReadonlyMap<string, string>;
  readonly audio?: NovelAudioSink;
  readonly charsPerSecond?: number;
}

export interface SceneReplaySession {
  readonly store: WorldStore;
  readonly runner: DialogueRunner;
  readonly controller: NovelController;
  readonly sceneName: string;
  readonly channelId: string;
  step(dt: number, input?: NovelStepInput): RunnerEvent[];
  advance(): RunnerEvent[];
  selectChoice(index: number): void;
  isEnded(): boolean;
  dispose(): void;
}

/**
 * Starts an isolated Scene Replay sandbox forked from `baseStore`.
 * Any flags, choices, stage changes, or read-line mutations during replay occur exclusively
 * inside the forked `WorldStore` and are discarded on `dispose()`.
 */
export function startSceneReplay<Name extends string>(
  baseStore: WorldStore,
  pbcBytes: Uint8Array,
  sceneName: SceneNameArgument<Name>,
  options?: SceneReplayOptions,
): SceneReplaySession {
  const channelId = options?.channelId ?? 'replay';
  const sandboxStore = baseStore.fork({ profileMode: 'clone' });

  // Reset session-scoped dialogue presentation tables in the sandbox so replay begins clean
  sandboxStore.table(SpeechChannelTable).clear();
  sandboxStore.table(NovelStageTable).clear();
  sandboxStore.table(BacklogTable).clear();
  sandboxStore.resource(DialogueConfig).set({
    uiHidden: false,
    backlogOpen: false,
    saveMenuOpen: false,
  });

  const runner = new DialogueRunner({
    pbc: pbcBytes,
    localeResolver: options?.localeResolver,
    fallbackStrings: options?.fallbackStrings,
    hostProcs: options?.hostProcs,
    hostProcsById: options?.hostProcsById,
    charsPerSecond: options?.charsPerSecond,
  });

  const controller = new NovelController({
    store: sandboxStore,
    runner,
    defaultChannelId: channelId,
    audio: options?.audio,
    lineIdByHash: options?.lineIdByHash,
    sceneTitles: options?.sceneTitles,
    speakerNames: options?.speakerNames,
  });

  controller.startScene(sceneName, { channelId });

  let disposed = false;

  return {
    store: sandboxStore,
    runner,
    controller,
    sceneName,
    channelId,

    step(dt: number, input?: NovelStepInput): RunnerEvent[] {
      if (disposed) return [];
      return controller.step(dt, input);
    },

    advance(): RunnerEvent[] {
      if (disposed) return [];
      return controller.advance(channelId);
    },

    selectChoice(index: number): void {
      if (disposed) return;
      controller.selectChoice(index, channelId);
    },

    isEnded(): boolean {
      if (disposed) return true;
      const ch = runner.getChannelState(channelId);
      return !ch || ch.waitMode === 'ended';
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      runner.stopChannel(channelId);
      sandboxStore.unloadScene();
      sandboxStore.table(SpeechChannelTable).clear();
      sandboxStore.table(NovelStageTable).clear();
      sandboxStore.table(BacklogTable).clear();
    },
  };
}

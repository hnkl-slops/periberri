/**
 * Takes channels away from the AI for fixed events, dialogue cutscenes, hit-stuns, grabs, or boss phase transitions:
 * - Stored in `WorldStore` via `ChannelOverrideTable`.
 * - `interruptEntity` fires `onInterrupt` synchronously on preempted FSMs/tactics.
 * - Discards commands of async workers for locked channels, from the frame they are locked in.
 * - Exposes fixed animation/pose override while active. The AI resumes once released/expired.
 */

import { defineTable, t, type EntityId, type WorldStore } from '@periberri/core';

/**
 * Built-in `WorldStore` table tracking active Channel Overrides (`lifetime: 'scene'`, `sync: 'replicated'`).
 */
export const ChannelOverrideTable = defineTable(
  'ChannelOverride',
  {
    active: t.bool(false),
    allChannels: t.bool(false),
    remaining: t.f32(0),
    indefinite: t.bool(false),
    anim: t.str(''),
    reason: t.str(''),
    generation: t.u32(0),
  },
  { lifetime: 'scene', sync: 'replicated' },
);

export interface InterruptEntityOptions<Ch extends string = string> {
  /** Which channels to lock: `'all'` or a specific subset (e.g. `['locomotion']`). */
  readonly channels: 'all' | readonly Ch[];
  /** Finite override duration in seconds. Omit for an indefinite lease released via `releaseOverride`. */
  readonly duration?: number;
  /** Fixed animation ID to play while overridden. */
  readonly anim?: string;
  /** Optional fixed pose data (e.g. target position/yaw/transform override). */
  readonly pose?: Readonly<Record<string, unknown>>;
  /** Diagnostic reason passed to `onInterrupt`. */
  readonly reason?: string;
  /** Invoked immediately when the override takes effect. */
  readonly onStart?: () => void;
  /** Invoked when the override expires or is released via `releaseOverride`. */
  readonly onEnd?: () => void;
}

export interface OverrideHandle {
  readonly entityId: EntityId;
  readonly generation: number;
  release(): boolean;
}

export interface ActiveOverrideView {
  readonly entityId: EntityId;
  readonly allChannels: boolean;
  readonly channels: ReadonlySet<string>;
  readonly anim: string;
  readonly pose?: Readonly<Record<string, unknown>>;
  readonly remaining: number;
  readonly indefinite: boolean;
  readonly reason: string;
  readonly generation: number;
}

export type EntityInterruptListener = (
  channels: 'all' | readonly string[],
  reason?: string,
) => void;

interface EntityOverrideRecord {
  allChannels: boolean;
  channels: Set<string>;
  pose?: Readonly<Record<string, unknown>>;
  onEnd?: () => void;
  generation: number;
}

interface StoreOverrideState {
  readonly records: Map<EntityId, EntityOverrideRecord>;
  readonly listeners: Map<EntityId, Set<EntityInterruptListener>>;
}

const storeStates = new WeakMap<WorldStore, StoreOverrideState>();

function getStoreState(store: WorldStore): StoreOverrideState {
  let state = storeStates.get(store);
  if (!state) {
    state = {
      records: new Map(),
      listeners: new Map(),
    };
    storeStates.set(store, state);
  }
  return state;
}

/**
 * Registers an `onInterrupt` listener for `entityId` on `store` (called automatically
 * when binding an agent or adding an agent to `AgentCrew`).
 * Returns an unsubscribe function.
 */
export function registerEntityInterruptListener(
  store: WorldStore,
  entityId: EntityId,
  listener: EntityInterruptListener,
): () => void {
  const state = getStoreState(store);
  let set = state.listeners.get(entityId);
  if (!set) {
    set = new Set();
    state.listeners.set(entityId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) {
      state.listeners.delete(entityId);
    }
  };
}

/**
 * Immediately interrupts autonomous AI on `entityId` for the specified channels:
 * 1. Writes lock & animation metadata into `ChannelOverrideTable` in `store`.
 * 2. Fires `onInterrupt` synchronously on all bound FSMs/tactics/agents (0-frame latency).
 * 3. Fires `options.onStart`.
 */
export function interruptEntity<Ch extends string = string>(
  store: WorldStore,
  entityId: EntityId,
  options: InterruptEntityOptions<Ch>,
): OverrideHandle {
  const state = getStoreState(store);
  const table = store.table(ChannelOverrideTable);
  const prevRow = table.get(entityId);
  const prevRecord = state.records.get(entityId);

  // If replacing an existing active override, finish its previous onEnd hook first
  if (prevRecord?.onEnd) {
    const oldEnd = prevRecord.onEnd;
    prevRecord.onEnd = undefined;
    oldEnd();
  }

  const generation = ((prevRow?.generation ?? prevRecord?.generation ?? 0) + 1) >>> 0;
  const allChannels = options.channels === 'all';
  const channelSet = new Set<string>(allChannels ? [] : options.channels);
  const indefinite = options.duration === undefined;
  const remaining = indefinite ? 0 : Math.max(0, options.duration!);
  const anim = options.anim ?? '';
  const reason = options.reason ?? (anim ? `override:${anim}` : 'override');

  table.insert(entityId, {
    active: true,
    allChannels,
    remaining,
    indefinite,
    anim,
    reason,
    generation,
  });

  state.records.set(entityId, {
    allChannels,
    channels: channelSet,
    pose: options.pose,
    onEnd: options.onEnd,
    generation,
  });

  // Fire onInterrupt synchronously at 0-frame latency
  const listeners = state.listeners.get(entityId);
  if (listeners) {
    const channelsArg: 'all' | readonly string[] = allChannels ? 'all' : [...channelSet];
    for (const fn of listeners) {
      fn(channelsArg, reason);
    }
  }

  options.onStart?.();

  return {
    entityId,
    generation,
    release: () => releaseOverride(store, entityId),
  };
}

/**
 * Releases an active Channel Override on `entityId` (all channels, or only a subset).
 * Triggers `onEnd` and immediately resumes autonomous AI when no overridden channels remain.
 */
export function releaseOverride<Ch extends string = string>(
  store: WorldStore,
  entityId: EntityId,
  channels?: 'all' | readonly Ch[],
): boolean {
  const state = storeStates.get(store);
  const table = store.hasTable(ChannelOverrideTable) ? store.table(ChannelOverrideTable) : null;
  const record = state?.records.get(entityId);
  const hasRow = table !== null && table.has(entityId);

  if (!record && !hasRow) return false;

  if (channels !== undefined && channels !== 'all' && record && !record.allChannels) {
    for (let i = 0; i < channels.length; i++) {
      record.channels.delete(channels[i]!);
    }
    if (record.channels.size > 0) {
      return true;
    }
  }

  const onEnd = record?.onEnd;
  state?.records.delete(entityId);
  if (table && hasRow) {
    table.remove(entityId);
  }
  onEnd?.();
  return true;
}

/**
 * Advances timers for finite-duration Channel Overrides in `WorldStore`,
 * automatically releasing expired overrides and calling their `onEnd` callbacks.
 */
export function tickChannelOverrides(store: WorldStore, dt: number): void {
  if (dt <= 0 || !store.isTablePopulated(ChannelOverrideTable)) return;

  const table = store.table(ChannelOverrideTable);
  const activeCol = table.columns.active as Uint8Array;
  const indefCol = table.columns.indefinite as Uint8Array;
  const remCol = table.columns.remaining as Float32Array;
  const entities = table.entities;
  const expired: EntityId[] = [];

  for (let row = 0; row < table.count; row++) {
    if (activeCol[row] === 0 || indefCol[row] !== 0) continue;
    const nextRem = remCol[row]! - dt;
    remCol[row] = nextRem;
    if (nextRem <= 1e-6) {
      expired.push(entities[row]!);
    }
  }

  if (table.count > 0) {
    table.markChanged();
  }

  for (let i = 0; i < expired.length; i++) {
    releaseOverride(store, expired[i]!);
  }
}

/**
 * O(1) check whether `channel` is currently locked by a Channel Override on `entityId`.
 */
export function isChannelOverridden(
  store: WorldStore,
  entityId: EntityId,
  channel: string,
): boolean {
  if (!store.isTablePopulated(ChannelOverrideTable)) return false;
  const table = store.table(ChannelOverrideTable);
  const row = table.rowOf(entityId);
  if (row === -1) return false;
  if ((table.columns.active as Uint8Array)[row] === 0) return false;
  if ((table.columns.allChannels as Uint8Array)[row] !== 0) return true;

  const record = storeStates.get(store)?.records.get(entityId);
  return record ? record.channels.has(channel) : false;
}

/**
 * Returns the active override details for `entityId` (including fixed `anim` and `pose`),
 * or `null` if autonomous AI currently controls all channels.
 */
export function getActiveOverride(
  store: WorldStore,
  entityId: EntityId,
): ActiveOverrideView | null {
  if (!store.isTablePopulated(ChannelOverrideTable)) return null;
  const table = store.table(ChannelOverrideTable);
  const row = table.rowOf(entityId);
  if (row === -1) return null;
  if ((table.columns.active as Uint8Array)[row] === 0) return null;

  const record = storeStates.get(store)?.records.get(entityId);
  return {
    entityId,
    allChannels: (table.columns.allChannels as Uint8Array)[row] !== 0,
    channels: record ? record.channels : new Set<string>(),
    anim: (table.columns.anim as string[])[row]!,
    pose: record?.pose,
    remaining: (table.columns.remaining as Float32Array)[row]!,
    indefinite: (table.columns.indefinite as Uint8Array)[row] !== 0,
    reason: (table.columns.reason as string[])[row]!,
    generation: (table.columns.generation as Uint32Array)[row]!,
  };
}

/**
 * Filters a map of per-channel intents for `entityId`, stripping any locked channels
 * with 0-frame latency.
 */
export function filterIntentsByOverride<
  Ch extends string,
  IntentMap extends Record<Ch, unknown>,
>(
  store: WorldStore,
  entityId: EntityId,
  intents: Partial<IntentMap>,
): Partial<IntentMap> {
  if (!store.isTablePopulated(ChannelOverrideTable)) return intents;
  const table = store.table(ChannelOverrideTable);
  const row = table.rowOf(entityId);
  if (row === -1 || (table.columns.active as Uint8Array)[row] === 0) return intents;
  if ((table.columns.allChannels as Uint8Array)[row] !== 0) return {};

  const record = storeStates.get(store)?.records.get(entityId);
  if (!record) return intents;

  const out: Partial<IntentMap> = {};
  for (const [ch, val] of Object.entries(intents)) {
    if (!record.channels.has(ch)) {
      (out as Record<string, unknown>)[ch] = val;
    }
  }
  return out;
}

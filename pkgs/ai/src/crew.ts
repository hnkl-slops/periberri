/**
 * Sharded Multi-Worker `AgentCrew` Runner (`@periberri/ai`).
 *
 * - Distributes agents across `@periberri/hal` `WorkerPool` shards (default `agentsPerCrew = 16`).
 * - Snapshot-In: encodes `WorldView` once using `@periberri/net` `Field<T>` into `ArrayBuffer`s.
 * - Coalesces `dt` automatically when a worker shard lags behind (`acquireBuffer() === null`).
 * - Action-Out: decodes `[EntityId, LogicalAction][]` and drops the actions of channels that are locked in
 *   `ChannelOverrideTable`, since the worker may have chosen them before the lock.
 */

import type { EntityId, WorldStore } from '@periberri/core';
import {
  InlineWorkerPool,
  type InlineWorkerHandler,
  type WorkerPool,
} from '@periberri/hal';
import { Reader, Writer, type Field } from '@periberri/net';
import type {
  AgentDebugSnapshot,
  AgentDef,
  AgentInstance,
} from './agent.ts';
import type { Objective } from './combinators.ts';
import type { MemorySchema } from './memory.ts';
import {
  isChannelOverridden,
  registerEntityInterruptListener,
} from './override.ts';

/** Logical action emitted by an agent channel (same shape as human player actions). */
export interface LogicalAction<Ch extends string = string, Payload = unknown> {
  readonly channel: Ch;
  readonly payload: Payload;
}

export type CrewActionEntry<Ch extends string = string, Payload = unknown> = [
  entityId: EntityId,
  action: LogicalAction<Ch, Payload>,
];

export interface AgentCrewOptions<
  Ch extends string,
  M extends MemorySchema,
  WorldView,
  Event,
  IntentMap extends Record<Ch, unknown>,
  ActionPayload,
> {
  readonly agent: AgentDef<Ch, M, WorldView, Event, IntentMap>;
  /** `@periberri/net` codec field for read-only snapshot input (`Snapshot-In`). */
  readonly snapField: Field<WorldView>;
  /** `@periberri/net` codec field for logical action payload output (`Action-Out`). */
  readonly actionField: Field<ActionPayload>;
  /** Maximum agents assigned to a shard before spawning another shard (default `16`). */
  readonly agentsPerCrew?: number;
  /** Maximum worker shards to spawn (default `6`). */
  readonly maxCrews?: number;
  /** Base deterministic seed (default `1`). */
  readonly seed?: number;
  /** Ping-pong `ArrayBuffer` size per shard in bytes (default `65536`). */
  readonly bufferByteLength?: number;
  /** Factory creating each shard's `@periberri/hal` `WorkerPool` (defaults to `InlineWorkerPool`). */
  readonly createWorkerPool?: (
    handler: InlineWorkerHandler,
    bufferByteLength: number,
  ) => WorkerPool;
  /** Optional `WorldStore` enabling 0-frame `ChannelOverrideTable` interruption & stale action filtering. */
  readonly store?: WorldStore;
  /** Converts a channel's typed intent into the wire `ActionPayload` (defaults to identity). */
  readonly toAction?: <K extends Ch>(channel: K, intent: IntentMap[K]) => ActionPayload;
  /** Optional factory providing an initial `Objective` per spawned entity. */
  readonly objectiveFactory?: (entityId: EntityId) => Objective<any, any> | undefined;
}

interface Shard<
  Ch extends string,
  M extends MemorySchema,
  WorldView,
  Event,
  IntentMap extends Record<Ch, unknown>,
> {
  readonly index: number;
  readonly pool: WorkerPool;
  readonly agents: Map<EntityId, AgentInstance<Ch, M, WorldView, Event, IntentMap>>;
  readonly unsubs: Map<EntityId, () => void>;
  /** Coalesced delta time accumulated while all ping-pong buffers on this shard are busy. */
  pendingDt: number;
  lastCompletedSeq: number;
}

/**
 * Runs agents on several workers. Each shard gets a snapshot of the world and answers with actions.
 */
export class AgentCrew<
  Ch extends string,
  M extends MemorySchema,
  WorldView,
  Event = unknown,
  IntentMap extends Record<Ch, unknown> = Record<Ch, unknown>,
  ActionPayload = unknown,
> {
  private readonly agentDef: AgentDef<Ch, M, WorldView, Event, IntentMap>;
  private readonly snapField: Field<WorldView>;
  private readonly actionField: Field<ActionPayload>;
  private readonly agentsPerCrew: number;
  private readonly maxCrews: number;
  private readonly seed: number;
  private readonly bufferByteLength: number;
  private readonly createWorkerPool: (
    handler: InlineWorkerHandler,
    bufferByteLength: number,
  ) => WorkerPool;
  private readonly store?: WorldStore;
  private readonly toAction: <K extends Ch>(channel: K, intent: IntentMap[K]) => ActionPayload;
  private readonly objectiveFactory?: (entityId: EntityId) => Objective<any, any> | undefined;

  private readonly shards: Shard<Ch, M, WorldView, Event, IntentMap>[] = [];
  private readonly entityToShard = new Map<EntityId, Shard<Ch, M, WorldView, Event, IntentMap>>();
  private readonly snapWriter = new Writer(8192);
  private seq = 0;

  constructor(
    options: AgentCrewOptions<Ch, M, WorldView, Event, IntentMap, ActionPayload>,
  ) {
    this.agentDef = options.agent;
    this.snapField = options.snapField;
    this.actionField = options.actionField;
    this.agentsPerCrew = Math.max(1, options.agentsPerCrew ?? 16);
    this.maxCrews = Math.max(1, options.maxCrews ?? 6);
    this.seed = options.seed ?? 1;
    this.bufferByteLength = options.bufferByteLength ?? 64 * 1024;
    this.createWorkerPool =
      options.createWorkerPool ??
      ((handler, bytes) => new InlineWorkerPool(handler, bytes));
    this.store = options.store;
    this.toAction =
      options.toAction ?? ((_ch, intent) => intent as unknown as ActionPayload);
    this.objectiveFactory = options.objectiveFactory;
  }

  get shardCount(): number {
    return this.shards.length;
  }

  get agentCount(): number {
    return this.entityToShard.size;
  }

  /**
   * Assigns `entityId` to the least-loaded shard, spawning a new worker shard once all
   * existing shards reach `agentsPerCrew` (up to `maxCrews`).
   */
  add(
    entityId: EntityId,
    options?: { objective?: Objective<any, any>; seed?: number },
  ): void {
    if (this.entityToShard.has(entityId)) return;

    let chosen: Shard<Ch, M, WorldView, Event, IntentMap> | undefined;
    for (let i = 0; i < this.shards.length; i++) {
      const s = this.shards[i]!;
      if (!chosen || s.agents.size < chosen.agents.size) {
        chosen = s;
      }
    }

    if (!chosen || (chosen.agents.size >= this.agentsPerCrew && this.shards.length < this.maxCrews)) {
      chosen = this.spawnShard();
    }

    const instance = this.agentDef.spawn(entityId, {
      seed: options?.seed ?? this.seed,
      objective: options?.objective ?? this.objectiveFactory?.(entityId),
    });

    chosen.agents.set(entityId, instance);
    this.entityToShard.set(entityId, chosen);

    // Wire 0-frame synchronous `onInterrupt` notification from WorldStore's ChannelOverrideTable
    if (this.store) {
      const unsub = registerEntityInterruptListener(this.store, entityId, (channels, reason) => {
        instance.interrupt(channels as 'all' | readonly Ch[], undefined, reason);
      });
      chosen.unsubs.set(entityId, unsub);
    }
  }

  remove(entityId: EntityId): boolean {
    const shard = this.entityToShard.get(entityId);
    if (!shard) return false;
    const inst = shard.agents.get(entityId);
    inst?.dispose();
    shard.agents.delete(entityId);
    const unsub = shard.unsubs.get(entityId);
    unsub?.();
    shard.unsubs.delete(entityId);
    this.entityToShard.delete(entityId);
    return true;
  }

  /** Delivers an event to a single agent. */
  receive(entityId: EntityId, event: Event, world?: WorldView): void {
    const inst = this.entityToShard.get(entityId)?.agents.get(entityId);
    inst?.receive(event, world);
  }

  /** Broadcasts an event to every agent across all shards. */
  broadcast(event: Event, world?: WorldView): void {
    for (let s = 0; s < this.shards.length; s++) {
      for (const inst of this.shards[s]!.agents.values()) {
        inst.receive(event, world);
      }
    }
  }

  /** Resets `perLife` memory and FSMs for a respawned agent. */
  notifyRespawn(entityId: EntityId): void {
    this.entityToShard.get(entityId)?.agents.get(entityId)?.notifyRespawn();
  }

  /** Resets `perLife` and `perMatch` memory across all agents. */
  resetMatch(): void {
    for (let s = 0; s < this.shards.length; s++) {
      for (const inst of this.shards[s]!.agents.values()) {
        inst.resetMatch();
      }
    }
  }

  /** Updates an agent's pluggable `Objective` slot. */
  setObjective(entityId: EntityId, objective: Objective<any, any> | undefined): void {
    this.entityToShard.get(entityId)?.agents.get(entityId)?.setObjective(objective);
  }

  /**
   * Returns a plain inspectable debug snapshot of `entityId` (no private casts needed).
   */
  debugSnapshot(entityId: EntityId): AgentDebugSnapshot<Ch> | undefined {
    return this.entityToShard.get(entityId)?.agents.get(entityId)?.debugSnapshot();
  }

  /** Returns the pending coalesced `dt` waiting on shard `shardIndex` (useful for diagnostics). */
  pendingDtOfShard(shardIndex: number): number {
    return this.shards[shardIndex]?.pendingDt ?? 0;
  }

  /**
   * Submits a snapshot (`Snapshot-In`) to all shards, coalescing `dt` automatically on any
   * shard whose `WorkerPool` ping-pong slots are currently saturated, then drains and filters
   * ready outputs (`Action-Out`).
   */
  step(dt: number, snapshot: WorldView): CrewActionEntry<Ch, ActionPayload>[] {
    if (this.shards.length === 0) return [];

    // Encode snapshot once via @periberri/net Writer
    this.snapWriter.reset();
    this.snapField.write(this.snapWriter, snapshot);
    const snapBytes = this.snapWriter.viewBytes();
    const seq = ++this.seq;

    for (let s = 0; s < this.shards.length; s++) {
      const shard = this.shards[s]!;
      if (shard.agents.size === 0) continue;

      shard.pendingDt += dt;
      const buf = shard.pool.acquireBuffer();
      if (buf === null) {
        // Worker is lagging behind: the next snapshot it takes carries the accumulated `pendingDt`.
        continue;
      }

      const headerBytes = 12; // seq(u32) + dt(f32) + snapLen(u32)
      const totalBytes = headerBytes + snapBytes.byteLength;
      if (totalBytes > buf.byteLength) {
        shard.pool.releaseBuffer(buf);
        throw new RangeError(
          `AgentCrew snapshot (${totalBytes} bytes) exceeds WorkerPool buffer size (${buf.byteLength} bytes)`,
        );
      }

      const view = new DataView(buf);
      view.setUint32(0, seq, true);
      view.setFloat32(4, shard.pendingDt, true);
      view.setUint32(8, snapBytes.byteLength, true);
      new Uint8Array(buf, headerBytes, snapBytes.byteLength).set(snapBytes);

      shard.pendingDt = 0;
      shard.pool.submit(buf, totalBytes);
    }

    return this.poll();
  }

  /**
   * Drains completed worker responses from all shards, releases ping-pong `ArrayBuffer`s,
   * filters out any actions targeting channels locked in `ChannelOverrideTable` (0-frame latency),
   * and returns `[EntityId, LogicalAction][]`.
   */
  poll(): CrewActionEntry<Ch, ActionPayload>[] {
    const out: CrewActionEntry<Ch, ActionPayload>[] = [];
    const channels = this.agentDef.channels;

    for (let s = 0; s < this.shards.length; s++) {
      const shard = this.shards[s]!;
      const responses = shard.pool.pollResponses();
      for (let i = 0; i < responses.length; i++) {
        const res = responses[i]!;
        if (res.byteLength >= 8) {
          const reader = new Reader(new Uint8Array(res.buffer, 0, res.byteLength));
          const seq = reader.u32();
          const count = reader.u32();
          shard.lastCompletedSeq = seq;

          for (let k = 0; k < count; k++) {
            const entityId = reader.i32();
            const chIdx = reader.u16();
            const payload = this.actionField.read(reader);
            const channel = channels[chIdx];
            if (channel === undefined) continue;

            // Zero-latency stale worker output filtering against ChannelOverrideTable
            if (this.store && isChannelOverridden(this.store, entityId, channel)) {
              continue;
            }
            out.push([entityId, { channel, payload }]);
          }
        }
        shard.pool.releaseBuffer(res.buffer);
      }
    }

    return out;
  }

  destroy(): void {
    for (let s = 0; s < this.shards.length; s++) {
      const shard = this.shards[s]!;
      for (const inst of shard.agents.values()) inst.dispose();
      for (const unsub of shard.unsubs.values()) unsub();
      shard.agents.clear();
      shard.unsubs.clear();
      shard.pool.destroy();
    }
    this.shards.length = 0;
    this.entityToShard.clear();
  }

  private spawnShard(): Shard<Ch, M, WorldView, Event, IntentMap> {
    const agents = new Map<EntityId, AgentInstance<Ch, M, WorldView, Event, IntentMap>>();
    const channels = this.agentDef.channels;
    const channelToIndex = new Map<string, number>();
    for (let i = 0; i < channels.length; i++) {
      channelToIndex.set(channels[i]!, i);
    }

    const snapField = this.snapField;
    const actionField = this.actionField;
    const toAction = this.toAction;
    const outWriter = new Writer(Math.min(8192, this.bufferByteLength));

    const handler: InlineWorkerHandler = (input, output): number => {
      const reader = new Reader(input);
      const seq = reader.u32();
      const dt = reader.f32();
      const snapLen = reader.u32();
      const snapSlice = reader.rawBytes(snapLen);
      const world = snapField.read(new Reader(snapSlice));

      const entries: Array<{ entityId: EntityId; chIdx: number; payload: ActionPayload }> = [];

      for (const [entityId, agent] of agents.entries()) {
        const intents = agent.tick(dt, world);
        for (let c = 0; c < channels.length; c++) {
          const ch = channels[c]!;
          const intent = intents[ch];
          if (intent === undefined) continue;
          entries.push({
            entityId,
            chIdx: channelToIndex.get(ch)!,
            payload: toAction(ch, intent),
          });
        }
      }

      outWriter.reset();
      outWriter.u32(seq);
      outWriter.u32(entries.length);
      for (let i = 0; i < entries.length; i++) {
        const e = entries[i]!;
        outWriter.i32(e.entityId);
        outWriter.u16(e.chIdx);
        actionField.write(outWriter, e.payload);
      }

      const bytes = outWriter.viewBytes();
      if (bytes.byteLength > output.byteLength) {
        throw new RangeError(
          `AgentCrew worker output (${bytes.byteLength} bytes) exceeds buffer size (${output.byteLength} bytes)`,
        );
      }
      output.set(bytes, 0);
      return bytes.byteLength;
    };

    const pool = this.createWorkerPool(handler, this.bufferByteLength);
    const shard: Shard<Ch, M, WorldView, Event, IntentMap> = {
      index: this.shards.length,
      pool,
      agents,
      unsubs: new Map(),
      pendingDt: 0,
      lastCompletedSeq: 0,
    };
    this.shards.push(shard);
    return shard;
  }
}

/**
 * Agents whose body is split into channels, which the game names: `['locomotion', 'combat', 'gadget']` for an FPS bot,
 * `['walk', 'gaze', 'emote']` for a villager. Each channel writes its intents independently of the others.
 */

import { Rng, type EntityId, type WorldStore } from '@periberri/core';
import {
  fsm,
  priority,
  type FsmConfig,
  type FsmDebugState,
  type FsmInstance,
  type Objective,
  type PrioritySelector,
  type Tactic,
} from './combinators.ts';
import {
  createBlackboard,
  type InferMemory,
  type MemoryDebugEntry,
  type MemorySchema,
} from './memory.ts';
import {
  isChannelOverridden,
  registerEntityInterruptListener,
} from './override.ts';

export interface ChannelWriter<
  Ch extends string,
  IntentMap extends Record<Ch, unknown> = Record<Ch, unknown>,
> {
  set<K extends Ch>(channel: K, intent: IntentMap[K]): void;
  get<K extends Ch>(channel: K): IntentMap[K] | undefined;
  clear<K extends Ch>(channel: K): void;
  has<K extends Ch>(channel: K): boolean;
  isLocked<K extends Ch>(channel: K): boolean;
  all(): Partial<IntentMap>;
}

export interface AgentEventContext<
  Ch extends string,
  M extends MemorySchema,
  WorldView = unknown,
> {
  readonly entity: EntityId;
  readonly clock: number;
  readonly world: WorldView | undefined;
  readonly mem: InferMemory<M>;
  readonly channels: readonly Ch[];
  readonly rng: Rng;
  setTtl<K extends keyof M & string>(key: K, value: InferMemory<M>[K], seconds: number): void;
  ttlRemaining<K extends keyof M & string>(key: K): number;
}

export interface AgentInterruptContext<
  Ch extends string,
  M extends MemorySchema,
  WorldView = unknown,
> {
  readonly entity: EntityId;
  readonly clock: number;
  readonly world: WorldView | undefined;
  readonly mem: InferMemory<M>;
  readonly channels: readonly Ch[];
}

export interface AgentDecideContext<
  Ch extends string,
  M extends MemorySchema,
  WorldView = unknown,
  IntentMap extends Record<Ch, unknown> = Record<Ch, unknown>,
  Obj extends Objective<any, any> = Objective<any, any>,
> {
  readonly entity: EntityId;
  readonly dt: number;
  readonly clock: number;
  readonly world: WorldView;
  readonly mem: InferMemory<M>;
  readonly channels: ChannelWriter<Ch, IntentMap>;
  readonly rng: Rng;
  readonly objective: Obj | undefined;
  setTtl<K extends keyof M & string>(key: K, value: InferMemory<M>[K], seconds: number): void;
  ttlRemaining<K extends keyof M & string>(key: K): number;
  /**
   * Retrieves or lazily initializes a channel-bound FSM stored on this agent instance.
   * Automatically receives `onInterrupt` when `channel` (or `'all'`) is overridden and
   * reports its live state in `agent.debugSnapshot()`.
   */
  fsm<S extends string, Out = void>(
    name: string,
    config: FsmConfig<S, AgentDecideContext<Ch, M, WorldView, IntentMap, Obj>, Out>,
    channel?: Ch,
  ): FsmInstance<S, AgentDecideContext<Ch, M, WorldView, IntentMap, Obj>, Out>;
  /**
   * Retrieves or lazily initializes a channel-bound `priority` tactic selector on this agent.
   */
  priority<Out = unknown>(
    name: string,
    tactics: readonly Tactic<AgentDecideContext<Ch, M, WorldView, IntentMap, Obj>, Out>[],
    channel?: Ch,
  ): PrioritySelector<AgentDecideContext<Ch, M, WorldView, IntentMap, Obj>, Out>;
}

export interface AgentConfig<
  Ch extends string,
  M extends MemorySchema,
  WorldView = unknown,
  Event = unknown,
  IntentMap extends Record<Ch, unknown> = Record<Ch, unknown>,
  Obj extends Objective<any, any> = Objective<any, any>,
> {
  readonly name?: string;
  readonly channels: readonly Ch[];
  readonly memory: M;
  readonly onEvent?: (
    ctx: AgentEventContext<Ch, M, WorldView>,
    event: Event,
  ) => void;
  readonly onInterrupt?: (
    ctx: AgentInterruptContext<Ch, M, WorldView>,
    interruptedChannels: readonly Ch[],
    reason?: string,
  ) => void;
  readonly decide: (
    ctx: AgentDecideContext<Ch, M, WorldView, IntentMap, Obj>,
  ) => void;
}

export interface SpawnAgentOptions<Obj extends Objective<any, any> = Objective<any, any>> {
  readonly seed?: number;
  readonly objective?: Obj;
  /** Optional `WorldStore` to automatically bind `ChannelOverrideTable` 0-frame interruption. */
  readonly store?: WorldStore;
}

export interface AgentDebugSnapshot<Ch extends string = string> {
  readonly entityId: EntityId;
  readonly name: string;
  readonly clock: number;
  readonly channels: readonly Ch[];
  readonly memory: Record<string, MemoryDebugEntry>;
  readonly fsms: Record<string, FsmDebugState>;
  readonly priorities: Record<string, string | null>;
  readonly lastIntents: Partial<Record<Ch, unknown>>;
  readonly objectiveId: string | null;
}

export interface AgentInstance<
  Ch extends string,
  M extends MemorySchema,
  WorldView = unknown,
  Event = unknown,
  IntentMap extends Record<Ch, unknown> = Record<Ch, unknown>,
  Obj extends Objective<any, any> = Objective<any, any>,
> {
  readonly entityId: EntityId;
  readonly name: string;
  readonly channels: readonly Ch[];
  readonly mem: InferMemory<M>;
  readonly clock: number;
  setObjective(objective: Obj | undefined): void;
  receive(event: Event, world?: WorldView): void;
  tick(
    dt: number,
    world: WorldView,
    lockedChannels?: ReadonlySet<Ch>,
  ): Partial<IntentMap>;
  notifyRespawn(): void;
  resetMatch(): void;
  interrupt(
    channels: 'all' | readonly Ch[],
    world?: WorldView,
    reason?: string,
  ): void;
  debugSnapshot(): AgentDebugSnapshot<Ch>;
  dispose(): void;
}

export interface AgentDef<
  Ch extends string,
  M extends MemorySchema,
  WorldView = unknown,
  Event = unknown,
  IntentMap extends Record<Ch, unknown> = Record<Ch, unknown>,
  Obj extends Objective<any, any> = Objective<any, any>,
> {
  readonly name: string;
  readonly channels: readonly Ch[];
  readonly memory: M;
  spawn(
    entityId: EntityId,
    options?: SpawnAgentOptions<Obj>,
  ): AgentInstance<Ch, M, WorldView, Event, IntentMap, Obj>;
}

let anonAgentCounter = 1;

/**
 * Defines the memory, body channels and event handling of a kind of agent.
 */
export function defineAgent<
  const Ch extends string,
  M extends MemorySchema,
  WorldView = unknown,
  Event = unknown,
  IntentMap extends Record<Ch, unknown> = Record<Ch, unknown>,
  Obj extends Objective<any, any> = Objective<any, any>,
>(
  config: AgentConfig<Ch, M, WorldView, Event, IntentMap, Obj>,
): AgentDef<Ch, M, WorldView, Event, IntentMap, Obj> {
  const name = config.name ?? `Agent_${anonAgentCounter++}`;
  const channels = [...config.channels] as readonly Ch[];
  const channelSet = new Set<string>(channels);

  return {
    name,
    channels,
    memory: config.memory,

    spawn(
      entityId: EntityId,
      options?: SpawnAgentOptions<Obj>,
    ): AgentInstance<Ch, M, WorldView, Event, IntentMap, Obj> {
      const bb = createBlackboard(config.memory);
      const rng = new Rng(((options?.seed ?? 1) ^ Math.imul(entityId | 0, 2654435761)) >>> 0);
      const boundStore = options?.store;
      let objective: Obj | undefined = options?.objective;
      let lastWorld: WorldView | undefined;
      let lastIntents: Partial<IntentMap> = {};

      const fsms = new Map<
        string,
        { channel: Ch | undefined; instance: FsmInstance<any, any, any> }
      >();
      const priorities = new Map<
        string,
        { channel: Ch | undefined; instance: PrioritySelector<any, any> }
      >();

      let currentIntents: Partial<IntentMap> = {};
      let currentLocked: ReadonlySet<string> | null = null;

      const isLockedNow = (ch: string): boolean => {
        if (currentLocked?.has(ch)) return true;
        if (boundStore && isChannelOverridden(boundStore, entityId, ch)) return true;
        return false;
      };

      const channelWriter: ChannelWriter<Ch, IntentMap> = {
        set<K extends Ch>(channel: K, intent: IntentMap[K]): void {
          if (!channelSet.has(channel)) {
            throw new Error(`Agent "${name}" has no channel "${channel}"`);
          }
          if (isLockedNow(channel)) return;
          currentIntents[channel] = intent;
        },
        get<K extends Ch>(channel: K): IntentMap[K] | undefined {
          return currentIntents[channel];
        },
        clear<K extends Ch>(channel: K): void {
          delete currentIntents[channel];
        },
        has<K extends Ch>(channel: K): boolean {
          return currentIntents[channel] !== undefined;
        },
        isLocked<K extends Ch>(channel: K): boolean {
          return isLockedNow(channel);
        },
        all(): Partial<IntentMap> {
          return { ...currentIntents };
        },
      };

      const makeDecideContext = (
        dt: number,
        world: WorldView,
      ): AgentDecideContext<Ch, M, WorldView, IntentMap, Obj> => {
        const ctx: AgentDecideContext<Ch, M, WorldView, IntentMap, Obj> = {
          entity: entityId,
          dt,
          clock: bb.clock(),
          world,
          mem: bb.state,
          channels: channelWriter,
          rng,
          objective,
          setTtl: (k, v, sec) => bb.setWithTtl(k, v, sec),
          ttlRemaining: (k) => bb.remaining(k),
          fsm<S extends string, Out = void>(
            fsmName: string,
            fsmCfg: FsmConfig<S, AgentDecideContext<Ch, M, WorldView, IntentMap, Obj>, Out>,
            channel?: Ch,
          ) {
            let entry = fsms.get(fsmName);
            if (!entry) {
              entry = { channel, instance: fsm(fsmCfg) };
              fsms.set(fsmName, entry);
            }
            return entry.instance as FsmInstance<
              S,
              AgentDecideContext<Ch, M, WorldView, IntentMap, Obj>,
              Out
            >;
          },
          priority<Out = unknown>(
            prioName: string,
            tactics: readonly Tactic<
              AgentDecideContext<Ch, M, WorldView, IntentMap, Obj>,
              Out
            >[],
            channel?: Ch,
          ) {
            let entry = priorities.get(prioName);
            if (!entry) {
              entry = { channel, instance: priority(tactics) };
              priorities.set(prioName, entry);
            }
            return entry.instance as PrioritySelector<
              AgentDecideContext<Ch, M, WorldView, IntentMap, Obj>,
              Out
            >;
          },
        };
        return ctx;
      };

      const handleInterrupt = (
        targetChannels: 'all' | readonly Ch[],
        world?: WorldView,
        reason?: string,
      ): void => {
        const affected: Ch[] =
          targetChannels === 'all' ? [...channels] : [...targetChannels];
        const affectedSet = new Set<string>(affected);
        const w = world !== undefined ? world : lastWorld;
        const dummyCtx = makeDecideContext(0, w as WorldView);

        for (const entry of fsms.values()) {
          if (
            targetChannels === 'all' ||
            entry.channel === undefined ||
            affectedSet.has(entry.channel)
          ) {
            entry.instance.interrupt(dummyCtx, reason);
          }
        }

        for (const entry of priorities.values()) {
          if (
            targetChannels === 'all' ||
            entry.channel === undefined ||
            affectedSet.has(entry.channel)
          ) {
            entry.instance.interrupt(dummyCtx, reason);
          }
        }

        for (let i = 0; i < affected.length; i++) {
          const ch = affected[i]!;
          delete currentIntents[ch];
          delete lastIntents[ch];
        }

        objective?.onInterrupt?.(dummyCtx, reason);
        config.onInterrupt?.(
          {
            entity: entityId,
            clock: bb.clock(),
            world: w,
            mem: bb.state,
            channels,
          },
          affected,
          reason,
        );
      };

      let unsubOverride: (() => void) | null = null;
      if (boundStore) {
        unsubOverride = registerEntityInterruptListener(
          boundStore,
          entityId,
          (chs, reason) => {
            handleInterrupt(chs as 'all' | readonly Ch[], lastWorld, reason);
          },
        );
      }

      return {
        entityId,
        name,
        channels,
        get mem(): InferMemory<M> {
          return bb.state;
        },
        get clock(): number {
          return bb.clock();
        },

        setObjective(next: Obj | undefined): void {
          objective = next;
        },

        receive(event: Event, world?: WorldView): void {
          if (world !== undefined) lastWorld = world;
          config.onEvent?.(
            {
              entity: entityId,
              clock: bb.clock(),
              world: world !== undefined ? world : lastWorld,
              mem: bb.state,
              channels,
              rng,
              setTtl: (k, v, sec) => bb.setWithTtl(k, v, sec),
              ttlRemaining: (k) => bb.remaining(k),
            },
            event,
          );
        },

        tick(
          dt: number,
          world: WorldView,
          lockedChannels?: ReadonlySet<Ch>,
        ): Partial<IntentMap> {
          lastWorld = world;
          bb.advance(dt);
          currentIntents = {};
          currentLocked = lockedChannels ?? null;

          const ctx = makeDecideContext(dt, world);
          config.decide(ctx);

          // Ensure locked channels are never emitted
          const out: Partial<IntentMap> = {};
          for (let i = 0; i < channels.length; i++) {
            const ch = channels[i]!;
            if (isLockedNow(ch)) continue;
            const val = currentIntents[ch];
            if (val !== undefined) {
              out[ch] = val;
            }
          }

          currentLocked = null;
          lastIntents = out;
          return out;
        },

        notifyRespawn(): void {
          bb.notifyRespawn();
          for (const entry of fsms.values()) {
            entry.instance.reset();
          }
          for (const entry of priorities.values()) {
            entry.instance.reset();
          }
          objective?.onRespawn?.();
          lastIntents = {};
        },

        resetMatch(): void {
          bb.resetMatch();
          for (const entry of fsms.values()) {
            entry.instance.reset();
          }
          for (const entry of priorities.values()) {
            entry.instance.reset();
          }
          objective?.onRespawn?.();
          lastIntents = {};
        },

        interrupt(
          targetChannels: 'all' | readonly Ch[],
          world?: WorldView,
          reason?: string,
        ): void {
          handleInterrupt(targetChannels, world, reason);
        },

        debugSnapshot(): AgentDebugSnapshot<Ch> {
          const fsmSnap: Record<string, FsmDebugState> = {};
          for (const [k, entry] of fsms.entries()) {
            fsmSnap[k] = entry.instance.debugState();
          }
          const prioSnap: Record<string, string | null> = {};
          for (const [k, entry] of priorities.entries()) {
            prioSnap[k] = entry.instance.activeName;
          }
          return {
            entityId,
            name,
            clock: bb.clock(),
            channels,
            memory: bb.snapshot(),
            fsms: fsmSnap,
            priorities: prioSnap,
            lastIntents: { ...lastIntents } as Partial<Record<Ch, unknown>>,
            objectiveId: objective?.id ?? null,
          };
        },

        dispose(): void {
          unsubOverride?.();
          unsubOverride = null;
        },
      };
    },
  };
}

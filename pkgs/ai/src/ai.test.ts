import { describe, expect, it } from 'vitest';
import { WorldStore, type EntityId } from '@periberri/core';
import type { InlineWorkerHandler, WorkerPool, WorkerResponse } from '@periberri/hal';
import { arrayOf, f32, i32, str, structOf } from '@periberri/net';
import {
  AgentCrew,
  ChannelOverrideTable,
  createBlackboard,
  defineAgent,
  fsm,
  getActiveOverride,
  interruptEntity,
  isChannelOverridden,
  perLife,
  perMatch,
  perSession,
  priority,
  releaseOverride,
  scoreBest,
  tickChannelOverrides,
  ttl,
  type Objective,
} from './index.ts';

/**
 * Controllable async `WorkerPool` test double simulating a lagging worker thread
 * (jobs stay in-flight until `flush()` is explicitly called).
 */
class DeferredWorkerPool implements WorkerPool {
  readonly inFlightLimit: number;
  readonly bufferByteLength: number;

  private readonly freeBuffers: ArrayBuffer[] = [];
  private readonly pendingJobs: Array<{ jobId: number; buffer: ArrayBuffer; byteLength: number }> = [];
  private readonly readyResponses: WorkerResponse[] = [];
  private readonly handler: InlineWorkerHandler;
  private readonly outScratch: ArrayBuffer;
  private nextJobId = 1;

  constructor(handler: InlineWorkerHandler, bufferByteLength = 65536, inFlightLimit = 2) {
    this.handler = handler;
    this.bufferByteLength = bufferByteLength;
    this.inFlightLimit = inFlightLimit;
    this.outScratch = new ArrayBuffer(bufferByteLength);
    for (let i = 0; i < inFlightLimit; i++) {
      this.freeBuffers.push(new ArrayBuffer(bufferByteLength));
    }
  }

  get pendingCount(): number {
    return this.pendingJobs.length + this.readyResponses.length;
  }

  acquireBuffer(): ArrayBuffer | null {
    return this.freeBuffers.pop() ?? null;
  }

  submit(buffer: ArrayBuffer, byteLength: number): number {
    const jobId = this.nextJobId++;
    this.pendingJobs.push({ jobId, buffer, byteLength });
    return jobId;
  }

  /** Simulates the worker thread finishing queued jobs asynchronously. */
  flush(): number {
    const count = this.pendingJobs.length;
    while (this.pendingJobs.length > 0) {
      const job = this.pendingJobs.shift()!;
      const inView = new Uint8Array(job.buffer, 0, job.byteLength);
      const outView = new Uint8Array(this.outScratch);
      const outLen = this.handler(inView, outView, job.jobId);
      new Uint8Array(job.buffer).set(outView.subarray(0, outLen), 0);
      this.readyResponses.push({ jobId: job.jobId, buffer: job.buffer, byteLength: outLen });
    }
    return count;
  }

  pollResponses(): readonly WorkerResponse[] {
    const out = [...this.readyResponses];
    this.readyResponses.length = 0;
    return out;
  }

  releaseBuffer(buffer: ArrayBuffer): void {
    if (this.freeBuffers.length < this.inFlightLimit) {
      this.freeBuffers.push(buffer);
    }
  }

  destroy(): void {
    this.freeBuffers.length = 0;
    this.pendingJobs.length = 0;
    this.readyResponses.length = 0;
  }
}

describe('@periberri/ai — Scoped Blackboard & Auto-Expiring TTL Memory', () => {
  it('auto-expires ttl slots without manual decay() and preserves perMatch/perSession across respawn', () => {
    const bb = createBlackboard({
      lastThreat: ttl<{ id: number; x: number }>(3.0),
      ammoUsed: perLife(0),
      nemesisId: perMatch<number | null>(null),
      careerKills: perSession(0),
    });

    bb.state.lastThreat = { id: 42, x: 10 };
    bb.state.ammoUsed = 18;
    bb.state.nemesisId = 99;
    bb.state.careerKills = 5;

    // Still alive after 2.5s
    bb.advance(2.5);
    expect(bb.state.lastThreat).toEqual({ id: 42, x: 10 });
    expect(bb.remaining('lastThreat')).toBeCloseTo(0.5, 4);

    // Auto-expired after another 0.6s (total 3.1s >= 3.0s) with ZERO decay() calls!
    bb.advance(0.6);
    expect(bb.state.lastThreat).toBeUndefined();
    expect(bb.remaining('lastThreat')).toBe(0);

    // Re-write TTL and trigger respawn -> perLife resets, perMatch & perSession persist!
    bb.state.lastThreat = { id: 7, x: 2 };
    bb.notifyRespawn();
    expect(bb.state.lastThreat).toBeUndefined();
    expect(bb.state.ammoUsed).toBe(0);
    expect(bb.state.nemesisId).toBe(99);
    expect(bb.state.careerKills).toBe(5);

    // resetMatch clears perMatch but preserves perSession
    bb.resetMatch();
    expect(bb.state.nemesisId).toBeNull();
    expect(bb.state.careerKills).toBe(5);
  });
});

describe('@periberri/ai — Utility Selector, Debounced/Timeout FSM & Priority', () => {
  it('applies sticky hysteresis bonus in scoreBest to prevent target thrashing', () => {
    interface Target {
      id: number;
      threat: number;
      isCarrier: boolean;
      isNemesis: boolean;
    }
    const targets: Target[] = [
      { id: 1, threat: 50, isCarrier: false, isNemesis: false },
      { id: 2, threat: 56, isCarrier: false, isNemesis: false },
      { id: 3, threat: 40, isCarrier: true, isNemesis: true },
    ];

    const STICKY_BONUS = 10;
    const CARRIER_BONUS = 15;
    const REVENGE_BONUS = 12;

    // Without carrier/revenge, target 1 stays locked over target 2 (50 + 10 > 56)
    const keepCurrent = scoreBest(
      targets.slice(0, 2),
      (t) => t.threat,
      { currentId: 1, getId: (t) => t.id, stickyBonus: STICKY_BONUS },
    );
    expect(keepCurrent?.item.id).toBe(1);
    expect(keepCurrent?.stickyApplied).toBe(true);
    expect(keepCurrent?.score).toBe(60);

    // Carrier + nemesis (40 + 15 + 12 = 67) cleanly overcomes sticky bonus (60)!
    const switchToCarrier = scoreBest(
      targets,
      (t) => t.threat + (t.isCarrier ? CARRIER_BONUS : 0) + (t.isNemesis ? REVENGE_BONUS : 0),
      { currentId: 1, getId: (t) => t.id, stickyBonus: STICKY_BONUS },
    );
    expect(switchToCarrier?.item.id).toBe(3);
    expect(switchToCarrier?.stickyApplied).toBe(false);
    expect(switchToCarrier?.score).toBe(67);
  });

  it('handles RunnerStage gather-timeout and 3s posture debounce in a single declarative FSM', () => {
    interface Ctx {
      alliesReady: boolean;
      underFire: boolean;
    }

    const log: string[] = [];
    const runner = fsm<'gather' | 'assault' | 'defend', Ctx, string>({
      id: 'runnerStage',
      initial: 'gather',
      debounceSeconds: 3.0,
      states: {
        gather: {
          enter: () => log.push('enter:gather'),
          tick: () => 'gathering',
          transitions: [
            { to: 'assault', when: (c) => c.alliesReady, holdSeconds: 0 },
            // Gather-timeout: push anyway after 6s even if allies never arrived
            { to: 'assault', afterSeconds: 6.0 },
          ],
        },
        assault: {
          enter: () => log.push('enter:assault'),
          tick: () => 'assaulting',
          transitions: [
            // Inherits FSM-level 3s debounce: must be underFire continuously for 3s
            { to: 'defend', when: (c) => c.underFire },
          ],
        },
        defend: {
          enter: () => log.push('enter:defend'),
          tick: () => 'defending',
        },
      },
    });

    const ctx: Ctx = { alliesReady: false, underFire: false };
    expect(runner.tick(ctx, 2.0)).toBe('gathering');
    expect(runner.tick(ctx, 3.5)).toBe('gathering');
    // At 6.0s total elapsed in gather -> automatic timeout transition to assault!
    expect(runner.tick(ctx, 0.5)).toBe('assaulting');
    expect(runner.state).toBe('assault');

    // Flicker underFire for 2s then false for 0.5s -> hold timer resets!
    ctx.underFire = true;
    runner.tick(ctx, 2.0);
    expect(runner.state).toBe('assault');
    ctx.underFire = false;
    runner.tick(ctx, 0.5);
    expect(runner.state).toBe('assault');

    // Continuous 3s underFire -> debounced transition to defend!
    ctx.underFire = true;
    runner.tick(ctx, 1.5);
    expect(runner.state).toBe('assault');
    runner.tick(ctx, 1.5);
    expect(runner.state).toBe('defend');
    expect(log).toEqual(['enter:gather', 'enter:assault', 'enter:defend']);
  });

  it('selects first-matching tactic with priority() and calls onInterrupt on preemption', () => {
    const interrupted: string[] = [];
    const selector = priority<{ danger: boolean; hasTarget: boolean }, string>([
      {
        name: 'evade',
        when: (c) => c.danger,
        run: () => 'dodge',
      },
      {
        name: 'chargeLaser',
        when: (c) => c.hasTarget,
        run: () => 'charging',
        onInterrupt: (_c, reason) => interrupted.push(reason ?? ''),
      },
      {
        name: 'patrol',
        run: () => 'walking',
      },
    ]);

    expect(selector.tick({ danger: false, hasTarget: true })).toEqual({
      matched: 'chargeLaser',
      value: 'charging',
    });

    // Higher-priority evade preempts chargeLaser and fires its onInterrupt!
    expect(selector.tick({ danger: true, hasTarget: true })).toEqual({
      matched: 'evade',
      value: 'dodge',
    });
    expect(interrupted).toEqual(['preempted:evade']);
  });
});

describe('@periberri/ai — Orthogonal Body Channels & Multi-Genre Usage', () => {
  it('runs orthogonal locomotion + combat + gadget channels simultaneously while carrying hostage', () => {
    interface FpsWorld {
      carryingHostage: boolean;
      rescuePoint: [number, number];
      enemy: { id: number; dist: number } | null;
      smokeReady: boolean;
    }

    type FpsIntents = {
      locomotion: { moveTo: [number, number]; sprint: boolean };
      combat: { shootTarget: number };
      gadget: { throwSmoke: boolean };
    };

    const hostageObjective: Objective<{ world: FpsWorld }, { extractTo: [number, number] }> = {
      id: 'hostage-extract',
      evaluate: ({ world }) =>
        world.carryingHostage ? { extractTo: world.rescuePoint } : undefined,
    };

    const BotAgent = defineAgent<
      'locomotion' | 'combat' | 'gadget',
      { nemesis: ReturnType<typeof perMatch<number | null>>; recentHit: ReturnType<typeof ttl<boolean>> },
      FpsWorld,
      { type: 'killedBy'; killerId: number },
      FpsIntents,
      typeof hostageObjective
    >({
      name: 'HostageBot',
      channels: ['locomotion', 'combat', 'gadget'] as const,
      memory: {
        nemesis: perMatch<number | null>(null),
        recentHit: ttl<boolean>(2.0),
      },
      onEvent(ctx, ev) {
        if (ev.type === 'killedBy') {
          ctx.mem.nemesis = ev.killerId;
        }
      },
      decide(ctx) {
        // Channel 1: Locomotion driven by pluggable Objective
        const plan = ctx.objective?.evaluate({ world: ctx.world });
        if (plan) {
          ctx.channels.set('locomotion', { moveTo: plan.extractTo, sprint: true });
        }

        // Channel 2: Independent Combat (fires while carrying hostage!)
        if (ctx.world.enemy) {
          ctx.channels.set('combat', { shootTarget: ctx.world.enemy.id });
        }

        // Channel 3: Independent Gadget
        if (ctx.world.smokeReady && ctx.world.carryingHostage) {
          ctx.channels.set('gadget', { throwSmoke: true });
        }
      },
    });

    const bot = BotAgent.spawn(1, { objective: hostageObjective });
    bot.receive({ type: 'killedBy', killerId: 77 });

    const intents = bot.tick(0.05, {
      carryingHostage: true,
      rescuePoint: [20, -10],
      enemy: { id: 77, dist: 12 },
      smokeReady: true,
    });

    // All three orthogonal channels emit independently on the same tick!
    expect(intents.locomotion).toEqual({ moveTo: [20, -10], sprint: true });
    expect(intents.combat).toEqual({ shootTarget: 77 });
    expect(intents.gadget).toEqual({ throwSmoke: true });

    // Built-in debugSnapshot() requires zero private casts
    const dbg = bot.debugSnapshot();
    expect(dbg.entityId).toBe(1);
    expect(dbg.objectiveId).toBe('hostage-extract');
    expect(dbg.memory.nemesis?.value).toBe(77);
    expect(dbg.lastIntents.locomotion).toEqual({ moveTo: [20, -10], sprint: true });
  });

  it('runs a completely non-FPS RPG town villager NPC (walk/gaze/emote) with dialogue interruption', () => {
    interface TownWorld {
      hour: number;
      playerNear: boolean;
      playerName: string;
    }

    type VillagerIntents = {
      walk: { destination: string };
      gaze: { lookAt: string };
      emote: { icon: string };
    };

    const VillagerAgent = defineAgent<
      'walk' | 'gaze' | 'emote',
      { greetedRecently: ReturnType<typeof ttl<boolean>>; friendship: ReturnType<typeof perSession<number>> },
      TownWorld,
      { type: 'gift'; amount: number },
      VillagerIntents
    >({
      name: 'BakerNpc',
      channels: ['walk', 'gaze', 'emote'] as const,
      memory: {
        greetedRecently: ttl<boolean>(10.0),
        friendship: perSession(0),
      },
      onEvent(ctx, ev) {
        if (ev.type === 'gift') ctx.mem.friendship += ev.amount;
      },
      decide(ctx) {
        const destination = ctx.world.hour < 18 ? 'bakery' : 'home';
        ctx.channels.set('walk', { destination });

        if (ctx.world.playerNear) {
          ctx.channels.set('gaze', { lookAt: ctx.world.playerName });
          if (!ctx.mem.greetedRecently) {
            ctx.mem.greetedRecently = true;
            ctx.channels.set('emote', { icon: 'wave' });
          }
        }
      },
    });

    const store = new WorldStore();
    const npcEntity = store.spawn();
    const npc = VillagerAgent.spawn(npcEntity, { store });

    // Walking to bakery while looking at player & waving on first encounter
    const t1 = npc.tick(0.5, { hour: 10, playerNear: true, playerName: 'Alice' });
    expect(t1.walk).toEqual({ destination: 'bakery' });
    expect(t1.gaze).toEqual({ lookAt: 'Alice' });
    expect(t1.emote).toEqual({ icon: 'wave' });

    // Second tick within 10s TTL: still walks & gazes, does not spam wave emote
    const t2 = npc.tick(1.0, { hour: 10, playerNear: true, playerName: 'Alice' });
    expect(t2.walk).toEqual({ destination: 'bakery' });
    expect(t2.gaze).toEqual({ lookAt: 'Alice' });
    expect(t2.emote).toBeUndefined();

    // Cutscene dialogue interrupts all channels cleanly
    interruptEntity(store, npcEntity, { channels: 'all', anim: 'dialogue_talk' });
    const t3 = npc.tick(1.0, { hour: 19, playerNear: true, playerName: 'Alice' });
    expect(t3).toEqual({});
    expect(getActiveOverride(store, npcEntity)?.anim).toBe('dialogue_talk');

    // Dialogue ends -> resumes walking home!
    releaseOverride(store, npcEntity);
    const t4 = npc.tick(1.0, { hour: 19, playerNear: false, playerName: 'Alice' });
    expect(t4.walk).toEqual({ destination: 'home' });
    npc.dispose();
  });
});

describe('@periberri/ai — Sharded AgentCrew, dt Coalescing & 0-Frame Channel Override', () => {
  interface SimSnap {
    tick: number;
    targetX: number;
  }

  const snapField = structOf<SimSnap>({
    tick: i32,
    targetX: f32,
  });

  const actionField = structOf<{ cmd: string; val: number }>({
    cmd: str,
    val: f32,
  });

  it('interrupts an active worker bot at 0-frame latency, discards stale worker outputs, and resumes after expiry', () => {
    const store = new WorldStore();
    const botId = store.spawn();
    const pools: DeferredWorkerPool[] = [];

    let chargeActive = false;
    let interruptReason: string | undefined;
    let overrideStarted = 0;
    let overrideEnded = 0;

    const WorkerBot = defineAgent<
      'locomotion' | 'combat',
      { lastDt: ReturnType<typeof perLife<number>> },
      SimSnap,
      never,
      { locomotion: { cmd: string; val: number }; combat: { cmd: string; val: number } }
    >({
      name: 'BossBot',
      channels: ['locomotion', 'combat'] as const,
      memory: { lastDt: perLife(0) },
      decide(ctx) {
        ctx.mem.lastDt = ctx.dt;
        const chargeFsm = ctx.fsm(
          'charge',
          {
            initial: 'charging',
            states: {
              charging: {
                enter: () => {
                  chargeActive = true;
                },
                tick: () => 'charging',
                onInterrupt: (_c, reason) => {
                  chargeActive = false;
                  interruptReason = reason;
                  return 'recover';
                },
              },
              recover: {
                tick: () => 'recovering',
                transitions: [{ to: 'charging', afterSeconds: 0.2 }],
              },
            },
          },
          'locomotion',
        );

        const stateName = chargeFsm.tick(ctx, ctx.dt);
        ctx.channels.set('locomotion', { cmd: `move:${stateName}`, val: ctx.world.targetX });
        ctx.channels.set('combat', { cmd: 'shoot', val: ctx.world.tick });
      },
    });

    const crew = new AgentCrew({
      agent: WorkerBot,
      snapField,
      actionField,
      store,
      createWorkerPool: (handler, bytes) => {
        const p = new DeferredWorkerPool(handler, bytes, 2);
        pools.push(p);
        return p;
      },
    });

    crew.add(botId);

    // Tick 1: submit snapshot, flush worker, verify charging state is active
    crew.step(0.05, { tick: 1, targetX: 10 });
    pools[0]!.flush();
    const firstActs = crew.poll();
    expect(chargeActive).toBe(true);
    expect(firstActs).toHaveLength(2);

    // Tick 2: submit snapshot while bot is active -> worker computes STALE locomotion+combat actions
    crew.step(0.05, { tick: 2, targetX: 20 });
    pools[0]!.flush();

    // BEFORE poll() consumes the stale worker output, hit-stun interrupts 'locomotion' on this exact frame!
    interruptEntity(store, botId, {
      channels: ['locomotion'],
      duration: 1.0,
      anim: 'stun_stagger',
      reason: 'heavy_hit',
      onStart: () => {
        overrideStarted += 1;
      },
      onEnd: () => {
        overrideEnded += 1;
      },
    });

    // 0-frame latency guarantees:
    // 1. Preempted FSM's onInterrupt fired synchronously immediately!
    expect(chargeActive).toBe(false);
    expect(interruptReason).toBe('heavy_hit');
    expect(overrideStarted).toBe(1);
    expect(isChannelOverridden(store, botId, 'locomotion')).toBe(true);
    expect(isChannelOverridden(store, botId, 'combat')).toBe(false);
    expect(getActiveOverride(store, botId)?.anim).toBe('stun_stagger');
    expect(store.table(ChannelOverrideTable).has(botId)).toBe(true);

    // 2. Stale async worker output for locked 'locomotion' is DISCARDED at 0-frame latency,
    //    while unlocked 'combat' still passes through!
    const filteredActs = crew.poll();
    expect(filteredActs).toEqual([[botId, { channel: 'combat', payload: { cmd: 'shoot', val: 2 } }]]);

    // Advance override duration to expiry -> onEnd fires & autonomous AI seamlessly resumes!
    tickChannelOverrides(store, 0.6);
    expect(isChannelOverridden(store, botId, 'locomotion')).toBe(true);
    expect(overrideEnded).toBe(0);

    tickChannelOverrides(store, 0.5);
    expect(isChannelOverridden(store, botId, 'locomotion')).toBe(false);
    expect(getActiveOverride(store, botId)).toBeNull();
    expect(overrideEnded).toBe(1);

    // Next tick resumes both locomotion and combat!
    crew.step(0.05, { tick: 3, targetX: 30 });
    pools[0]!.flush();
    const resumedActs = crew.poll();
    expect(resumedActs.some(([, a]) => a.channel === 'locomotion')).toBe(true);
    expect(resumedActs.some(([, a]) => a.channel === 'combat')).toBe(true);

    crew.destroy();
  });

  it('shards agents across WorkerPools (agentsPerCrew = 16) and coalesces dt when workers lag behind', () => {
    const pools: DeferredWorkerPool[] = [];
    const seenDts: number[] = [];

    const SimpleBot = defineAgent<
      'move',
      { ticks: ReturnType<typeof perLife<number>> },
      { ids: number[] },
      never,
      { move: { cmd: string; val: number } }
    >({
      name: 'CrowdBot',
      channels: ['move'] as const,
      memory: { ticks: perLife(0) },
      decide(ctx) {
        ctx.mem.ticks += 1;
        if (ctx.entity === 1) seenDts.push(ctx.dt);
        ctx.channels.set('move', { cmd: 'step', val: ctx.dt });
      },
    });

    const crew = new AgentCrew({
      agent: SimpleBot,
      snapField: structOf({ ids: arrayOf(i32) }),
      actionField,
      agentsPerCrew: 16,
      maxCrews: 6,
      createWorkerPool: (handler, bytes) => {
        const p = new DeferredWorkerPool(handler, bytes, 2);
        pools.push(p);
        return p;
      },
    });

    // Add 35 agents -> ceil(35 / 16) = 3 shards
    for (let id = 1 as EntityId; id <= 35; id++) {
      crew.add(id);
    }
    expect(crew.agentCount).toBe(35);
    expect(crew.shardCount).toBe(3);

    // Fill both IN_FLIGHT=2 slots without flushing -> 3rd and 4th step() calls must coalesce dt!
    crew.step(0.05, { ids: [1] });
    crew.step(0.05, { ids: [1] });
    crew.step(0.05, { ids: [1] }); // saturated -> pendingDt += 0.05
    crew.step(0.05, { ids: [1] }); // saturated -> pendingDt += 0.05 (total 0.10)
    expect(crew.pendingDtOfShard(0)).toBeCloseTo(0.10, 5);

    // Flush & drain saturated jobs, freeing buffers
    for (const p of pools) p.flush();
    const drained = crew.poll();
    expect(drained.length).toBe(35 * 2);

    // Next step submits coalesced dt = 0.10 + 0.05 = 0.15!
    crew.step(0.05, { ids: [1] });
    for (const p of pools) p.flush();
    crew.poll();

    expect(seenDts.length).toBe(3);
    expect(seenDts[0]).toBeCloseTo(0.05, 4);
    expect(seenDts[1]).toBeCloseTo(0.05, 4);
    expect(seenDts[2]).toBeCloseTo(0.15, 4);

    // Debug snapshot directly inspectable through crew
    const snap = crew.debugSnapshot(1);
    expect(snap?.memory.ticks?.value).toBe(3);
    expect(snap?.clock).toBeCloseTo(0.25, 4);

    crew.destroy();
  });
});

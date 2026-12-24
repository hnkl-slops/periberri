# `@periberri/ai`

Building blocks for NPC decisions: memory that expires, scoring, state machines, separate channels for each part of the body, and interruption. It does not assume a coordinate system.

## Modules

- **Scoped Blackboard & Auto-Expiring `ttl` Memory (`memory.ts`)**: `ttl<T>(seconds)` expires on the agent's clock. `perLife` and `perMatch` values reset when you call `notifyRespawn()` and `resetMatch()`.
- **Decision Combinators (`combinators.ts`)**:
  - `scoreBest(candidates, scorer, { currentId, getId, stickyBonus })`: utility selector with sticky hysteresis.
  - `fsm({ initial, debounceSeconds, states })`: debounced (`holdSeconds` / `debounceSeconds`) and timeout-aware (`afterSeconds`) finite state machine with `onInterrupt` cleanup.
  - `priority([...tactics])` & pluggable `Objective` interface.
- **Orthogonal Body Channels (`agent.ts`)**: `defineAgent({ channels, memory, onEvent, onInterrupt, decide })` sets an intent for each channel (`['locomotion', 'combat', 'gadget']` or `['walk', 'gaze', 'emote']`) with built-in `agent.debugSnapshot()`.
- **Channel Lease / Override (`override.ts`)**: `ChannelOverrideTable` in `WorldStore`, `interruptEntity`, `releaseOverride`, `tickChannelOverrides`, `isChannelOverridden`, and `getActiveOverride` — calls `onInterrupt` immediately and drops commands for the overridden channels. Timed overrides end only if you call `tickChannelOverrides` each frame.
- **`AgentCrew` (`crew.ts`)**: Runs agents in groups (`agentsPerCrew = 16`) on the main thread. The groups exchange data in a form meant for workers, but running them in real workers is not supported yet. It feeds `@periberri/net` `ArrayBuffer` snapshots (`Snapshot-In`), filters outputs through `ChannelOverrideTable`, and returns `[EntityId, LogicalAction][]` (`Action-Out`).

## Usage

```ts
import { WorldStore } from '@periberri/core';
import {
  defineAgent,
  interruptEntity,
  perLife,
  perMatch,
  releaseOverride,
  ttl,
} from '@periberri/ai';

const GuardAgent = defineAgent({
  name: 'Guard',
  channels: ['locomotion', 'combat'] as const,
  memory: {
    lastSeen: ttl<[number, number]>(4.0),
    ammoUsed: perLife(0),
    nemesisId: perMatch<number | null>(null),
  },
  decide(ctx) {
    if (ctx.mem.lastSeen) {
      ctx.channels.set('locomotion', { moveTo: ctx.mem.lastSeen });
    }
  },
});

const store = new WorldStore();
const id = store.spawn();
const guard = GuardAgent.spawn(id, { store });

interruptEntity(store, id, { channels: 'all', anim: 'stunned', duration: 1.5 });
releaseOverride(store, id);
```

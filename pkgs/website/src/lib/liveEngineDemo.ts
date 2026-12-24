import { AgentCrew, defineAgent, perLife, scoreBest, ttl } from '@periberri/ai';
import {
  DSP_SAMPLE_RATE,
  GLASS,
  STEEL,
  WOOD,
  rectangularPlateModes,
  synthesizeSfx,
  type SfxRecipe,
  type StereoBuffer,
} from '@periberri/audio';
import {
  Transform,
  WorldStore,
  defineBehavior,
  defineResource,
  propagateTransforms,
  t,
  type EntityId,
} from '@periberri/core';
import {
  DialogueRunner,
  compilePbtalk,
  type ChannelSnapshot,
  type ChoiceOptionView,
  type CompilePbtalkResult,
} from '@periberri/dialogue';
import {
  bakeTacticalNav,
  buildLevelBoxIndex,
  compileLevelSketch,
  findPath,
  type BakedNav,
  type LevelData,
  type LevelSketch,
  type Vec3Tuple,
} from '@periberri/level';
import { f32, i32, structOf } from '@periberri/net';
import {
  evaluateAnalyticContactAo,
  layoutText,
  sliceVisibleGlyphs,
  type AoCapsule,
  type AoMovingBox,
  type PositionedGlyph,
  type TextLayoutResult,
} from '@periberri/render';

// ============================================================================
// 1. Arena demo (@periberri/level + @periberri/core + @periberri/ai + @periberri/render)
// ============================================================================

export const DEMO_ARENA_SKETCH: LevelSketch = {
  id: 'website_courtyard',
  size: 24,
  depth: 20,
  terrain: {
    spacing: 4,
    baseHeight: 0,
    controlPoints: [{ x: 0, z: 0, radiusX: 12, radiusZ: 10, height: 0, flat: 1 }],
  },
  buildings: [
    {
      id: 'north_atrium',
      x: 0,
      z: -5.5,
      width: 10,
      depth: 6,
      floors: 2,
      floorHeight: 3.2,
      wallThickness: 0.35,
      slabThickness: 0.25,
      wallFinish: 'concrete',
      floorFinish: 'floor',
      roofFinish: 'concrete',
      baseY: 0,
      openings: [
        {
          wall: 'south',
          floor: 0,
          offset: 0,
          width: 2.8,
          height: 2.5,
          kind: 'door',
          mechanism: true,
        },
        {
          wall: 'south',
          floor: 1,
          offset: 0,
          width: 4.2,
          height: 1.5,
          sill: 0.9,
          kind: 'window',
          glass: true,
        },
      ],
    },
  ],
  roads: [
    {
      id: 'courtyard_walk',
      width: 3,
      kind: 'walk',
      finish: 'concrete',
      sampleSpacing: 4,
      nodes: [
        { p: [-9, 2], out: [-4, 2] },
        { p: [0, 2], in: [-3, 2], out: [3, 2] },
        { p: [9, 2], in: [4, 2] },
      ],
    },
  ],
  spawns: [
    [-5.5, 0, 4.5],
    [5.5, 0, 3.5],
  ],
};

/**
 * Moves one panel of the sliding glass door.
 */
export const SlidingDoorBehavior = defineBehavior({
  name: 'SlidingDoor',
  lifetime: 'scene',
  state: {
    openAmount: t.f32(0),
    openTarget: t.f32(0),
    speed: t.f32(2.6),
    baseX: t.f32(0),
    slideRange: t.f32(1.45),
  },
  onEach(self, dt) {
    const delta = self.openTarget - self.openAmount;
    const maxStep = self.speed * dt;
    if (Math.abs(delta) <= maxStep) {
      self.openAmount = self.openTarget;
    } else {
      self.openAmount += Math.sign(delta) * maxStep;
    }
    self.transform.x = self.baseX + self.openAmount * self.slideRange;
  },
});

interface ArenaSnapshot {
  readonly agentAX: number;
  readonly agentAZ: number;
  readonly agentBX: number;
  readonly agentBZ: number;
  readonly goalIndexA: number;
  readonly goalIndexB: number;
}

interface ArenaActionPayload {
  readonly desiredGoalIndex: number;
  readonly requestDoorOpen: number;
}

const arenaSnapField = structOf<ArenaSnapshot>({
  agentAX: f32,
  agentAZ: f32,
  agentBX: f32,
  agentBZ: f32,
  goalIndexA: i32,
  goalIndexB: i32,
});

const arenaActionField = structOf<ArenaActionPayload>({
  desiredGoalIndex: i32,
  requestDoorOpen: i32,
});

const PATROL_CANDIDATES: readonly Vec3Tuple[] = [
  [-5.5, 0, 4.5],
  [0, 0, -5.0],
  [5.5, 0, 4.0],
  [-4.0, 0, -0.5],
  [4.0, 0, -0.5],
  [0, 0, 6.5],
];

const CourtyardScoutAgent = defineAgent<
  'locomotion' | 'door',
  {
    currentGoal: ReturnType<typeof perLife<number>>;
    doorHold: ReturnType<typeof ttl<number>>;
  },
  ArenaSnapshot,
  never,
  {
    locomotion: ArenaActionPayload;
    door: ArenaActionPayload;
  }
>({
  name: 'CourtyardScout',
  channels: ['locomotion', 'door'],
  memory: {
    currentGoal: perLife(0),
    doorHold: ttl<number>(1.2, { initial: 0 }),
  },
  decide(ctx) {
    const isFirst = ctx.entity % 2 === 1;
    const ax = isFirst ? ctx.world.agentAX : ctx.world.agentBX;
    const az = isFirst ? ctx.world.agentAZ : ctx.world.agentBZ;
    const currentIdx = isFirst ? ctx.world.goalIndexA : ctx.world.goalIndexB;
    ctx.mem.currentGoal = currentIdx;

    const currentTarget = PATROL_CANDIDATES[currentIdx % PATROL_CANDIDATES.length]!;
    const distToGoal = Math.hypot(currentTarget[0] - ax, currentTarget[2] - az);

    let nextGoal = currentIdx;
    if (distToGoal < 0.7) {
      const scored = scoreBest(
        PATROL_CANDIDATES.map((pos, idx) => ({ idx, pos })),
        (cand) => {
          if (cand.idx === currentIdx) return -10;
          const dist = Math.hypot(cand.pos[0] - ax, cand.pos[2] - az);
          return dist + (cand.idx === 1 ? 1.5 : 0);
        },
        { stickyBonus: 0.35 },
      );
      if (scored) {
        nextGoal = scored.item.idx;
      }
    }

    const nearDoor = Math.hypot(ax, az - -2.5) < 3.6;
    if (nearDoor) {
      ctx.setTtl('doorHold', 1, 1.1);
    }

    ctx.channels.set('locomotion', {
      desiredGoalIndex: nextGoal,
      requestDoorOpen: ctx.mem.doorHold ?? 0,
    });
  },
});

export interface ArenaAgentView {
  readonly entity: EntityId;
  readonly label: string;
  readonly color: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly contactAo: number;
  readonly path: readonly Vec3Tuple[];
}

export interface ArenaDoorView {
  readonly leftX: number;
  readonly rightX: number;
  readonly z: number;
  readonly openAmount: number;
  readonly contactAo: number;
}

export interface ArenaDemoRuntime {
  readonly store: WorldStore;
  readonly level: LevelData;
  readonly nav: BakedNav;
  readonly doorLeftEntity: EntityId;
  readonly doorRightEntity: EntityId;
  readonly agentEntities: readonly [EntityId, EntityId];
  step(dt: number): void;
  routeLeadToNextSpot(): Vec3Tuple;
  getAgents(): readonly ArenaAgentView[];
  getDoor(): ArenaDoorView;
  getStats(): {
    readonly solidCount: number;
    readonly navNodeCount: number;
    readonly coverSpotCount: number;
    readonly perchCount: number;
    readonly activePathPoints: number;
    readonly doorOpenAmount: number;
  };
}

export function createArenaDemoRuntime(): ArenaDemoRuntime {
  const level = compileLevelSketch(DEMO_ARENA_SKETCH);
  level.solids.push(
    { finish: 'concrete', min: [-4.8, 0, 1.4], max: [-2.2, 1.4, 2.0] },
    { finish: 'concrete', min: [2.2, 0, 1.4], max: [4.8, 1.4, 2.0] },
    { finish: 'metal', min: [-1.2, 0, 4.4], max: [1.2, 1.2, 5.0] },
  );
  level.boxIndex = buildLevelBoxIndex(level.solids, 4);

  const nav = bakeTacticalNav(level, {
    cellSize: 1.0,
    terrainCellSize: 2.0,
    perchMinElevation: 2.2,
    coverWallDist: 1.8,
  });

  const store = new WorldStore();
  const xform = store.table(Transform);

  // Two opposing sliding glass door panels driven by SlidingDoorBehavior
  const doorLeftEntity = store.spawn();
  const doorRightEntity = store.spawn();
  xform.insert(doorLeftEntity, { x: -0.68, y: 1.1, z: -2.5 });
  xform.insert(doorRightEntity, { x: 0.68, y: 1.1, z: -2.5 });
  SlidingDoorBehavior.attach(store, doorLeftEntity, {
    openAmount: 0,
    openTarget: 0,
    speed: 2.4,
    baseX: -0.68,
    slideRange: -1.2,
  });
  SlidingDoorBehavior.attach(store, doorRightEntity, {
    openAmount: 0,
    openTarget: 0,
    speed: 2.4,
    baseX: 0.68,
    slideRange: 1.2,
  });

  // Two autonomous agent entities in WorldStore
  const agentA = store.spawn();
  const agentB = store.spawn();
  xform.insert(agentA, { x: -5.5, y: 0, z: 4.5 });
  xform.insert(agentB, { x: 5.5, y: 0, z: 3.5 });

  const crew = new AgentCrew({
    agent: CourtyardScoutAgent,
    snapField: arenaSnapField,
    actionField: arenaActionField,
    store,
    seed: 42,
  });
  crew.add(agentA);
  crew.add(agentB);

  let goalIndexA = 1; // head into the north atrium through the sliding doorway
  let goalIndexB = 3; // flank courtyard cover
  let pathA: Vec3Tuple[] = [];
  let pathB: Vec3Tuple[] = [];
  let waypointIdxA = 0;
  let waypointIdxB = 0;

  const setGoalA = (idx: number) => {
    goalIndexA = idx % PATROL_CANDIDATES.length;
    const row = xform.get(agentA);
    const from: Vec3Tuple = row ? [row.x, row.y, row.z] : [-5.5, 0, 4.5];
    pathA = findPath(nav, from, PATROL_CANDIDATES[goalIndexA]!);
    if (pathA.length === 0) {
      pathA = [PATROL_CANDIDATES[goalIndexA]!];
    }
    waypointIdxA = 0;
  };

  const setGoalB = (idx: number) => {
    goalIndexB = idx % PATROL_CANDIDATES.length;
    const row = xform.get(agentB);
    const from: Vec3Tuple = row ? [row.x, row.y, row.z] : [5.5, 0, 3.5];
    pathB = findPath(nav, from, PATROL_CANDIDATES[goalIndexB]!);
    if (pathB.length === 0) {
      pathB = [PATROL_CANDIDATES[goalIndexB]!];
    }
    waypointIdxB = 0;
  };

  setGoalA(goalIndexA);
  setGoalB(goalIndexB);

  const moveAlongPath = (
    entity: EntityId,
    path: readonly Vec3Tuple[],
    wpIdx: number,
    speed: number,
    dt: number,
  ): number => {
    const row = xform.get(entity);
    if (!row || wpIdx >= path.length) return wpIdx;
    const target = path[wpIdx]!;
    const dx = target[0] - row.x;
    const dz = target[2] - row.z;
    const dist = Math.hypot(dx, dz);
    const stepDist = speed * dt;
    if (dist <= stepDist + 0.08) {
      xform.set(entity, { x: target[0], y: target[1], z: target[2] });
      return wpIdx + 1;
    }
    const nx = row.x + (dx / dist) * stepDist;
    const nz = row.z + (dz / dist) * stepDist;
    xform.set(entity, {
      x: nx,
      y: row.y,
      z: nz,
      ry: Math.atan2(dx, dz),
    });
    return wpIdx;
  };

  const buildMovingDoorBoxes = (): AoMovingBox[] => {
    const dl = xform.get(doorLeftEntity)!;
    const dr = xform.get(doorRightEntity)!;
    return [
      { min: [dl.x - 0.65, 0, dl.z - 0.1], max: [dl.x + 0.65, 2.2, dl.z + 0.1], reach: 0.9 },
      { min: [dr.x - 0.65, 0, dr.z - 0.1], max: [dr.x + 0.65, 2.2, dr.z + 0.1], reach: 0.9 },
    ];
  };

  const buildAgentCapsules = (): AoCapsule[] => {
    const ra = xform.get(agentA)!;
    const rb = xform.get(agentB)!;
    return [
      { ax: ra.x, ay: 0.35, az: ra.z, bx: ra.x, by: 1.35, bz: ra.z, radius: 0.32 },
      { ax: rb.x, ay: 0.35, az: rb.z, bx: rb.x, by: 1.35, bz: rb.z, radius: 0.32 },
    ];
  };

  const step = (dt: number): void => {
    const clampedDt = Math.min(0.05, Math.max(0.001, dt));
    const ra = xform.get(agentA)!;
    const rb = xform.get(agentB)!;

    const actions = crew.step(clampedDt, {
      agentAX: ra.x,
      agentAZ: ra.z,
      agentBX: rb.x,
      agentBZ: rb.z,
      goalIndexA,
      goalIndexB,
    });

    let wantsDoorOpen = false;
    for (let i = 0; i < actions.length; i++) {
      const [ent, act] = actions[i]!;
      if (act.payload.requestDoorOpen > 0) {
        wantsDoorOpen = true;
      }
      if (ent === agentA && act.payload.desiredGoalIndex !== goalIndexA) {
        setGoalA(act.payload.desiredGoalIndex);
      } else if (ent === agentB && act.payload.desiredGoalIndex !== goalIndexB) {
        setGoalB(act.payload.desiredGoalIndex);
      }
    }

    waypointIdxA = moveAlongPath(agentA, pathA, waypointIdxA, 2.7, clampedDt);
    waypointIdxB = moveAlongPath(agentB, pathB, waypointIdxB, 2.2, clampedDt);

    const doorState = store.table(SlidingDoorBehavior.stateTable);
    doorState.set(doorLeftEntity, { openTarget: wantsDoorOpen ? 1 : 0 });
    doorState.set(doorRightEntity, { openTarget: wantsDoorOpen ? 1 : 0 });

    SlidingDoorBehavior.tick(store, clampedDt);
    propagateTransforms(store);
  };

  const routeLeadToNextSpot = (): Vec3Tuple => {
    const nextIdx = (goalIndexA + 1) % PATROL_CANDIDATES.length;
    setGoalA(nextIdx);
    return PATROL_CANDIDATES[goalIndexA]!;
  };

  const getAgents = (): readonly ArenaAgentView[] => {
    const capsules = buildAgentCapsules();
    const doorBoxes = buildMovingDoorBoxes();
    const ra = xform.get(agentA)!;
    const rb = xform.get(agentB)!;

    const aoA = evaluateAnalyticContactAo([ra.x, 0.02, ra.z], [0, 1, 0], capsules, doorBoxes);
    const aoB = evaluateAnalyticContactAo([rb.x, 0.02, rb.z], [0, 1, 0], capsules, doorBoxes);

    return [
      {
        entity: agentA,
        label: 'Scout A',
        color: '#0ea5e9',
        x: ra.x,
        y: ra.y,
        z: ra.z,
        contactAo: aoA,
        path: pathA,
      },
      {
        entity: agentB,
        label: 'Scout B',
        color: '#f97316',
        x: rb.x,
        y: rb.y,
        z: rb.z,
        contactAo: aoB,
        path: pathB,
      },
    ];
  };

  const getDoor = (): ArenaDoorView => {
    const dl = xform.get(doorLeftEntity)!;
    const dr = xform.get(doorRightEntity)!;
    const ds = store.table(SlidingDoorBehavior.stateTable).get(doorRightEntity);
    const doorBoxes = buildMovingDoorBoxes();
    const aoDoor = evaluateAnalyticContactAo([dr.x, 0.02, dr.z], [0, 1, 0], [], doorBoxes);
    return {
      leftX: dl.x,
      rightX: dr.x,
      z: dl.z,
      openAmount: ds?.openAmount ?? 0,
      contactAo: aoDoor,
    };
  };

  const getStats = () => {
    const ds = store.table(SlidingDoorBehavior.stateTable).get(doorRightEntity);
    return {
      solidCount: level.solids.length,
      navNodeCount: nav.nodeCount,
      coverSpotCount: nav.coverSpots.length,
      perchCount: nav.perches.length,
      activePathPoints: pathA.length + pathB.length,
      doorOpenAmount: ds?.openAmount ?? 0,
    };
  };

  return {
    store,
    level,
    nav,
    doorLeftEntity,
    doorRightEntity,
    agentEntities: [agentA, agentB],
    step,
    routeLeadToNextSpot,
    getAgents,
    getDoor,
    getStats,
  };
}

// ============================================================================
// 2. Dialogue demo (@periberri/dialogue + @periberri/core)
// ============================================================================

export const DEMO_STORY_PBTALK = `@scene courtyard_ops, title="North Atrium Breach"

@transition rule="fade", duration=0.2
  @background courtyard_day
  @show maya, pose=stand, face=calm, at=left

maya(calm):
The scouts keep moving while we talk. Click to continue. #id:demo_001

maya(alert):
Wait, a sensor just tripped by the glass doors![!breach] I'll move out of your way. #id:demo_002
  !breach
    @combat.breach()
    @face maya, alert

> Keep the small window. #id:demo_c1
  maya(focus):
  Okay. You can see the whole courtyard this way. #id:demo_003
> Go back to the full window. #id:demo_c2
  @combat.standDown()
  maya(smile):
  Here I am again. This is all one script. #id:demo_004`;

export const DemoHudState = defineResource(
  'DemoHudState',
  {
    mode: t.str('adv'),
    breachCount: t.i32(0),
    lastCue: t.str(''),
  },
  { lifetime: 'session', sync: 'local' },
);

export interface StoryDemoState {
  readonly hudMode: 'adv' | 'comms';
  readonly breachCount: number;
  readonly lastCue: string;
  readonly speaker: string;
  readonly face: string;
  readonly fullText: string;
  readonly visibleText: string;
  readonly fullyRevealed: boolean;
  readonly choices: readonly ChoiceOptionView[] | null;
  readonly ended: boolean;
}

export interface StoryDemoRuntime {
  readonly store: WorldStore;
  readonly compiled: CompilePbtalkResult;
  readonly runner: DialogueRunner;
  step(dt: number): void;
  advance(): void;
  selectChoice(index: number): void;
  restart(): void;
  getState(): StoryDemoState;
}

export function createStoryDemoRuntime(): StoryDemoRuntime {
  const store = new WorldStore();
  const compiled = compilePbtalk(DEMO_STORY_PBTALK, { file: 'courtyard_ops.pbtalk' });

  const runner = new DialogueRunner({
    pbc: compiled.bytecode,
    fallbackStrings: compiled.stringTable,
    charsPerSecond: 52,
    hostProcs: {
      'combat.breach': () => {
        const res = store.resource(DemoHudState);
        res.set({
          mode: 'comms',
          breachCount: res.get().breachCount + 1,
          lastCue: 'breach',
        });
      },
      'combat.standDown': () => {
        store.resource(DemoHudState).set({
          mode: 'adv',
          lastCue: 'standDown',
        });
      },
    },
  });

  const restart = () => {
    store.resource(DemoHudState).set({
      mode: 'adv',
      lastCue: '',
    });
    runner.startScene('main', 'courtyard_ops');
    runner.step(0.016);
  };

  restart();

  const step = (dt: number) => {
    runner.step(Math.min(0.05, Math.max(0.001, dt)));
  };

  const advance = () => {
    const snap = runner.getChannelState('main');
    if (!snap || snap.waitMode === 'ended') {
      restart();
      return;
    }
    if (snap.waitMode === 'choice') {
      return;
    }
    runner.step(0.016, { advanceChannels: ['main'] });
  };

  const selectChoice = (index: number) => {
    const snap = runner.getChannelState('main');
    if (!snap || snap.waitMode !== 'choice') return;
    runner.selectChoice('main', index);
    runner.step(0.016);
  };

  const getState = (): StoryDemoState => {
    const snap: ChannelSnapshot | undefined = runner.getChannelState('main');
    const hud = store.resource(DemoHudState).get();
    const utt = snap?.utterance;
    const fullText = utt?.markup.plainText ?? '';
    const visibleChars = utt?.visibleChars ?? 0;
    const visibleText = Array.from(fullText).slice(0, visibleChars).join('');

    return {
      hudMode: hud.mode === 'comms' ? 'comms' : 'adv',
      breachCount: hud.breachCount,
      lastCue: hud.lastCue,
      speaker: utt?.displayName || (utt?.speaker ? utt.speaker[0]!.toUpperCase() + utt.speaker.slice(1) : 'Narrator'),
      face: utt?.face ?? 'calm',
      fullText,
      visibleText,
      fullyRevealed: Boolean(utt?.fullyRevealed),
      choices: snap?.choices ?? null,
      ended: !snap || snap.waitMode === 'ended',
    };
  };

  return {
    store,
    compiled,
    runner,
    step,
    advance,
    selectChoice,
    restart,
    getState,
  };
}

// ============================================================================
// 3. Sound demo (@periberri/audio)
// ============================================================================

export type SfxPresetId = 'steel-chime' | 'glass-ping' | 'wood-knock';

export interface SfxPresetMeta {
  readonly id: SfxPresetId;
  readonly label: string;
  readonly recipe: SfxRecipe;
}

export const DEMO_SFX_PRESETS: readonly SfxPresetMeta[] = [
  {
    id: 'steel-chime',
    label: 'Steel Chime',
    recipe: {
      duration: 0.45,
      seed: 101,
      normalizePeak: 0.85,
      layers: [
        {
          kind: 'modal',
          modes: rectangularPlateModes(0.18, 0.08, 0.004, STEEL, 0.06, 0.03, 0.0025).slice(0, 12),
          contact: 0.0012,
          gain: 1.0,
        },
      ],
    },
  },
  {
    id: 'glass-ping',
    label: 'Glass Ping',
    recipe: {
      duration: 0.42,
      seed: 202,
      normalizePeak: 0.85,
      layers: [
        {
          kind: 'modal',
          modes: rectangularPlateModes(0.12, 0.09, 0.003, GLASS, 0.04, 0.03, 0.0018).slice(0, 12),
          contact: 0.0008,
          gain: 1.0,
        },
      ],
    },
  },
  {
    id: 'wood-knock',
    label: 'Wood Knock',
    recipe: {
      duration: 0.35,
      seed: 303,
      normalizePeak: 0.85,
      layers: [
        {
          kind: 'modal',
          modes: rectangularPlateModes(0.24, 0.14, 0.014, WOOD, 0.08, 0.05, 0.015).slice(0, 10),
          contact: 0.003,
          gain: 1.0,
        },
      ],
    },
  },
];

export interface SoundDemoRuntime {
  synthesizePreset(presetId: SfxPresetId): StereoBuffer;
  getCurrentPreset(): SfxPresetId;
  getLastBuffer(): StereoBuffer;
}

export function createSoundDemoRuntime(): SoundDemoRuntime {
  let currentPreset: SfxPresetId = 'steel-chime';
  let lastBuffer = synthesizeSfx(DEMO_SFX_PRESETS[0]!.recipe, DSP_SAMPLE_RATE);

  const synthesizePreset = (presetId: SfxPresetId): StereoBuffer => {
    const preset = DEMO_SFX_PRESETS.find((p) => p.id === presetId) ?? DEMO_SFX_PRESETS[0]!;
    currentPreset = preset.id;
    lastBuffer = synthesizeSfx(preset.recipe, DSP_SAMPLE_RATE);
    return lastBuffer;
  };

  return {
    synthesizePreset,
    getCurrentPreset: () => currentPreset,
    getLastBuffer: () => lastBuffer,
  };
}

// ============================================================================
// 4. Text layout demo (@periberri/render)
// ============================================================================

export const DEMO_TYPOGRAPHY_SOURCE =
  '「昨日の[ruby=やつ]例の件[/ruby]、[em]本気[/em]なの？ Every line break and [ruby=ふりがな]振り仮名[/ruby] is placed before the text appears。」';

export interface TextDemoRuntime {
  readonly layout: TextLayoutResult;
  getVisibleGlyphs(visibleCount: number): readonly PositionedGlyph[];
}

export function createTextDemoRuntime(maxExtent = 460): TextDemoRuntime {
  const layout = layoutText(DEMO_TYPOGRAPHY_SOURCE, {
    fontSize: 20,
    maxExtent,
    lineHeight: 2.1,
    writingMode: 'horizontal-tb',
    locale: 'ja',
    rubyScale: 0.52,
    defaultColor: [0.07, 0.07, 0.07, 1],
  });

  return {
    layout,
    getVisibleGlyphs: (visibleCount: number) => sliceVisibleGlyphs(layout, visibleCount),
  };
}

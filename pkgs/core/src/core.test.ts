import { HeadlessInputDevice, HeadlessWindowSurface, type HeadlessGpuDevice } from '@periberri/hal';
import { createNativeHal } from '@periberri/hal/native';
import { WebInputDevice } from '@periberri/hal/web';
import { EnvelopeError } from '@periberri/net';
import { describe, expect, it, vi } from 'vitest';
import {
  ActionMapStack,
  BoxIndex,
  FixedLoop,
  Hierarchy,
  ProcedureRegistry,
  Rng,
  SceneArena,
  Transform,
  WorldStore,
  defineBehavior,
  defineGame,
  defineProcedure,
  defineResource,
  defineTable,
  getWorldMatrix,
  mulberry32,
  propagateTransforms,
  rayBox,
  setParent,
  t,
  vec3,
  vec3Add,
  vec3Cross,
} from './index.ts';

describe('@periberri/core', () => {
  it('provides deterministic PRNG (mulberry32 / Rng)', () => {
    const a = new Rng(12345);
    const b = new Rng(12345);
    const seqA = [a.next(), a.int(1, 100), a.range(-5, 5), a.bool(0.4)];
    const seqB = [b.next(), b.int(1, 100), b.range(-5, 5), b.bool(0.4)];
    expect(seqA).toEqual(seqB);

    const saved = a.getState();
    const next1 = a.nextU32();
    a.setState(saved);
    expect(a.nextU32()).toBe(next1);

    const fn1 = mulberry32(99);
    const fn2 = mulberry32(99);
    expect([fn1(), fn1(), fn1()]).toEqual([fn2(), fn2(), fn2()]);
  });

  it('performs zero-alloc Vec3 math into out parameters', () => {
    const a = vec3(1, 0, 0);
    const b = vec3(0, 1, 0);
    const out = vec3();
    expect(vec3Cross(out, a, b)).toBe(out);
    expect(Array.from(out)).toEqual([0, 0, 1]);
    vec3Add(out, a, b);
    expect(Array.from(out)).toEqual([1, 1, 0]);
  });

  it('allocates out of SceneArena and reuses pages with zero new allocations after reset', () => {
    const arena = new SceneArena({ pageSize: 4096, retainPages: 2 });
    const f1 = arena.allocF32(256); // 1024 bytes
    f1[0] = 42;
    const i1 = arena.allocI32(256); // 1024 bytes
    i1[10] = -7;
    const allocsAfterFirst = arena.pageAllocationCount;
    expect(allocsAfterFirst).toBe(1);

    arena.reset();
    expect(arena.usedBytes).toBe(0);

    // Re-allocating within retained pages causes zero new ArrayBuffer allocations and zeroes memory.
    const f2 = arena.allocF32(256);
    expect(f2[0]).toBe(0);
    expect(arena.pageAllocationCount).toBe(allocsAfterFirst);

    // Allocate across 4 pages, then verify reset trims down to retainPages (2)
    arena.allocU8(4096);
    arena.allocU8(4096);
    arena.allocU8(4096);
    expect(arena.retainedPageCount).toBeGreaterThan(2);
    arena.reset();
    expect(arena.retainedPageCount).toBe(2);
  });

  it('supports lazy 0-byte scene tables, SoA raw columns, unloadScene, and hibernation', () => {
    const Position = defineTable('Position', { x: 0, y: 0, z: 0 }, { lifetime: 'scene', sync: 'replicated' });
    const Progress = defineResource('Progress', { chapter: t.i32(1), flag: false }, { lifetime: 'session' });
    const SceneMeta = defineResource('SceneMeta', { name: 'town', weather: 'clear' }, { lifetime: 'scene' });

    const store = new WorldStore();
    const posTbl = store.table(Position);

    // Lazy 0-byte before first insert/reserve
    expect(posTbl.allocated).toBe(false);
    expect(posTbl.capacity).toBe(0);
    expect(store.sceneArena.pageAllocationCount).toBe(0);

    const e1 = store.spawn();
    const e2 = store.spawn();
    posTbl.insert(e1, { x: 10, y: 2, z: -3 });
    posTbl.insert(e2, { x: 20, y: 4, z: 5 });
    store.resource(SceneMeta).set({ name: 'inn', weather: 'rain' });
    store.resource(Progress).set({ chapter: 3, flag: true });

    expect(posTbl.allocated).toBe(true);
    expect(posTbl.columns.x).toBeInstanceOf(Float32Array);
    expect(posTbl.columns.x[0]).toBe(10);
    expect(posTbl.columns.x[1]).toBe(20);

    // Hibernate scene -> frees scene SoA buffers, preserves session Progress!
    const frozen = store.hibernateScene();
    expect(posTbl.allocated).toBe(false);
    expect(posTbl.count).toBe(0);
    expect(store.resource(SceneMeta).get().name).toBe('town');
    expect(store.resource(Progress).get()).toEqual({ chapter: 3, flag: true });

    // Wake scene -> restores scene tables & resources cleanly on SceneArena
    const arenaPagesBeforeWake = store.sceneArena.pageAllocationCount;
    store.wakeScene(frozen);
    expect(store.sceneArena.pageAllocationCount).toBe(arenaPagesBeforeWake);
    expect(posTbl.count).toBe(2);
    expect(posTbl.get(e1)).toEqual({ x: 10, y: 2, z: -3 });
    expect(posTbl.get(e2)).toEqual({ x: 20, y: 4, z: 5 });
    expect(store.resource(SceneMeta).get()).toEqual({ name: 'inn', weather: 'rain' });
  });

  it('migrates .psav saves backward-compatibly when fields are added, removed, or reordered', () => {
    // Version 1 schema
    const PlayerV1 = defineResource(
      'Player',
      { hp: t.f32(100), name: 'Hero', deprecatedField: t.i32(777) },
      { lifetime: 'session' },
    );
    const InventoryV1 = defineTable(
      'Inventory',
      { itemId: t.str(''), count: t.i32(1), oldTag: t.bool(true) },
      { lifetime: 'session' },
    );

    const storeV1 = new WorldStore();
    storeV1.resource(PlayerV1).set({ hp: 62.5, name: 'Alice', deprecatedField: 999 });
    const itemEnt = storeV1.spawn();
    storeV1.table(InventoryV1).insert(itemEnt, { itemId: 'key_red', count: 2, oldTag: true });

    const psavBytes = storeV1.saveLifetime('session');

    // Version 2 schema: removed `deprecatedField`/`oldTag`, reordered `name`/`hp`, added `mp` & `locked`
    const PlayerV2 = defineResource(
      'Player',
      { name: 'Hero', mp: t.f32(50), hp: t.f32(100) },
      { lifetime: 'session' },
    );
    const InventoryV2 = defineTable(
      'Inventory',
      { count: t.i32(1), locked: t.bool(false), itemId: t.str('') },
      { lifetime: 'session' },
    );

    const storeV2 = new WorldStore();
    storeV2.resource(PlayerV2);
    storeV2.table(InventoryV2);
    storeV2.loadLifetime('session', psavBytes);

    expect(storeV2.resource(PlayerV2).get()).toEqual({
      name: 'Alice',
      mp: 50, // default for newly added field
      hp: 62.5,
    });
    expect(storeV2.table(InventoryV2).get(itemEnt)).toEqual({
      count: 2,
      locked: false, // default for newly added field
      itemId: 'key_red',
    });

    // Corrupted .psav rejected via CRC32 envelope
    const corrupted = psavBytes.slice();
    corrupted[corrupted.length - 1] = (corrupted[corrupted.length - 1]! ^ 0xff) & 0xff;
    expect(() => storeV2.loadLifetime('session', corrupted)).toThrow(EnvelopeError);
  });

  it('keeps loaded rows apart from the entities of the open scene that have their ids', () => {
    const Item = defineTable('Item', { name: '', inside: t.entity(0) }, { lifetime: 'session' });
    const Wallet = defineResource('Wallet', { bag: t.entity(0) }, { lifetime: 'session' });
    const Mood = defineTable('Mood', { value: t.i32(0) }, { lifetime: 'session' });
    const openStore = (): WorldStore => {
      const store = new WorldStore();
      store.table(Item);
      store.table(Mood);
      store.resource(Wallet);
      return store;
    };

    const first = openStore();
    const villager = first.spawn();
    first.table(Transform).insert(villager);
    first.table(Mood).insert(villager, { value: 7 });
    const bag = first.spawn();
    const apple = first.spawn();
    first.table(Item).insert(bag, { name: 'bag' });
    first.table(Item).insert(apple, { name: 'apple', inside: bag });
    first.resource(Wallet).set({ bag });
    const bytes = first.saveLifetime('session');

    const second = openStore();
    const scene = [second.spawn(), second.spawn(), second.spawn()];
    for (const entity of scene) second.table(Transform).insert(entity);
    second.loadLifetime('session', bytes);

    // The villager is an entity of the scene, so its row stays with it.
    expect(second.table(Mood).get(villager)).toEqual({ value: 7 });
    for (const entity of scene) second.despawn(entity);
    const items = second.table(Item);
    expect(items.columns.name.slice(0, items.count)).toEqual(['bag', 'apple']);
    const newBag = items.entities[0]!;
    expect(items.get(items.entities[1]!)).toEqual({ name: 'apple', inside: newBag });
    expect(second.resource(Wallet).get().bag).toBe(newBag);

    // Going back within one playthrough brings the rows back under their own ids.
    first.table(Transform).insert(apple);
    first.table(Item).set(apple, { name: 'eaten' });
    first.loadLifetime('session', bytes);
    expect(first.table(Item).get(apple)).toEqual({ name: 'apple', inside: bag });
  });

  it('replicates sync: "replicated" schemas and isolates sandbox fork()', () => {
    const SyncState = defineTable('SyncState', { x: 0, hp: t.i32(100) }, { lifetime: 'scene', sync: 'replicated' });
    const LocalOnly = defineResource('LocalOnly', { cameraShake: 0 }, { lifetime: 'scene', sync: 'local' });
    const Profile = defineResource('Profile', { volume: 0.8, seenCount: t.i32(10) }, { lifetime: 'profile' });

    const host = new WorldStore();
    const e1 = host.spawn();
    host.table(SyncState).insert(e1, { x: 12.5, hp: 80 });
    host.resource(LocalOnly).set({ cameraShake: 1.5 });
    host.resource(Profile).set({ volume: 0.5, seenCount: 42 });

    const client = new WorldStore();
    client.table(SyncState);
    client.resource(LocalOnly);
    client.applyReplicatedSnapshot(host.saveReplicatedSnapshot());

    expect(client.table(SyncState).get(e1)).toEqual({ x: 12.5, hp: 80 });
    expect(client.resource(LocalOnly).get().cameraShake).toBe(0);

    // Sandbox fork for Novel scene replay
    const sandbox = host.fork();
    expect(sandbox.resource(Profile).get()).toEqual({ volume: 0.5, seenCount: 42 });
    // Profile is read-only by default in fork
    expect(() => sandbox.resource(Profile).set({ volume: 0.1 })).toThrow();

    // Mutating scene/session state in fork does not leak back to parent
    sandbox.table(SyncState).set(e1, { hp: 1 });
    expect(sandbox.table(SyncState).get(e1)?.hp).toBe(1);
    expect(host.table(SyncState).get(e1)?.hp).toBe(80);

    // Cloned profile fork allows isolated profile writes
    const writableFork = host.fork({ profileMode: 'clone' });
    writableFork.resource(Profile).set({ volume: 0.25 });
    expect(writableFork.resource(Profile).get().volume).toBe(0.25);
    expect(host.resource(Profile).get().volume).toBe(0.5);
  });

  it('propagates Transform hierarchy in 1 non-recursive topological pass', () => {
    const store = new WorldStore();
    const root = store.spawn();
    const mid = store.spawn();
    const leaf = store.spawn();

    const xform = store.table(Transform);
    xform.insert(root, { x: 10, y: 0, z: 0, sx: 2, sy: 2, sz: 2 });
    xform.insert(mid, { x: 5, y: 0, z: 0 });
    xform.insert(leaf, { x: 1, y: 3, z: 0 });

    // Intentionally register leaf->mid BEFORE mid->root to verify topological sorting!
    setParent(store, leaf, mid);
    setParent(store, mid, root);

    // Cycle detection
    expect(() => setParent(store, root, leaf)).toThrow(/cycle/i);

    propagateTransforms(store);

    // Verify Hierarchy rows are topologically ordered (depth ascending)
    const hier = store.table(Hierarchy);
    expect(Array.from(hier.columns.depth.subarray(0, hier.count))).toEqual([0, 1, 2]);

    // root at (10,0,0) scale 2 -> mid local (5,0,0) becomes world (20,0,0)
    // leaf local (1,3,0) becomes world (20 + 2*1, 0 + 2*3, 0) = (22, 6, 0)
    expect(xform.get(mid)?.wx).toBeCloseTo(20, 5);
    expect(xform.get(leaf)?.wx).toBeCloseTo(22, 5);
    expect(xform.get(leaf)?.wy).toBeCloseTo(6, 5);

    const leafMat = getWorldMatrix(store, leaf);
    expect(leafMat).not.toBeNull();
    expect(leafMat![12]).toBeCloseTo(22, 5);
    expect(leafMat![13]).toBeCloseTo(6, 5);
  });

  it('propagates a Transform changed after the propagation of the same tick, and one changed in a later tick', () => {
    const store = new WorldStore();
    const parent = store.spawn();
    const child = store.spawn();
    const xform = store.table(Transform);
    xform.insert(parent, { x: 1 });
    xform.insert(child, { x: 1 });
    setParent(store, child, parent);
    propagateTransforms(store);

    xform.set(parent, { x: 2 });
    propagateTransforms(store);
    expect(xform.get(child)?.wx).toBe(3);

    store.advanceTick();
    propagateTransforms(store);
    store.advanceTick();
    xform.set(parent, { x: 5 });
    propagateTransforms(store);
    expect(xform.get(child)?.wx).toBe(6);
  });

  it('executes defineBehavior with state, private ephemeral scratch, use deps, static cursor, and procedures', () => {
    const RigidBody = defineTable('RigidBody', { vx: 0, vy: 0 }, { lifetime: 'scene' });
    const Health = defineTable('Health', { hp: t.i32(100) }, { lifetime: 'session' });

    const seenSelfRefs = new Set<object>();
    const interactLog: string[] = [];

    const DoorBehavior = defineBehavior({
      name: 'SlidingDoor',
      use: { body: RigidBody },
      state: { open: false, speed: 2.0, key: 'red' },
      scratch: { phase: 0 },
      onMount(self) {
        self.scratch.phase = 1;
      },
      onEach(self, dt) {
        seenSelfRefs.add(self);
        self.scratch.phase += dt;
        if (self.open) {
          self.transform.x += self.speed * dt;
          self.body.vx = self.speed;
        }
        const hp = self.tryGet(Health);
        if (hp && hp.hp < 50) {
          self.open = false;
        }
      },
      onInteract(self) {
        self.open = !self.open;
        interactLog.push(`${self.entity}:${self.key}:${self.open}`);
      },
    });

    expect(DoorBehavior.stateTable.lifetime).toBe('session');
    expect(DoorBehavior.requiredTableList).toEqual([RigidBody]);

    const store = new WorldStore();
    const d1 = store.spawn();
    const d2 = store.spawn();

    // Missing required components throws unless autoAttachRequired is true
    expect(() => DoorBehavior.attach(store, d1)).toThrow(/Transform/);

    DoorBehavior.attach(store, d1, { open: true, speed: 4 }, { autoAttachRequired: true });
    DoorBehavior.attach(store, d2, { open: true, speed: 1, key: 'blue' }, { autoAttachRequired: true });
    store.table(Health).insert(d2, { hp: 30 });

    DoorBehavior.mount(store, d1);
    DoorBehavior.tick(store, 0.5);

    // Single preallocated static monomorphic cursor reused across all entities!
    expect(seenSelfRefs.size).toBe(1);
    expect(store.table(Transform).get(d1)?.x).toBeCloseTo(2.0, 5);
    expect(store.table(RigidBody).get(d1)?.vx).toBeCloseTo(4.0, 5);
    // d2 had hp < 50, so tryGet(Health) closed it
    expect(store.table(DoorBehavior.stateTable).get(d2)?.open).toBe(false);

    // Interact hook
    DoorBehavior.interact(store, d1);
    expect(interactLog).toEqual([`${d1}:red:false`]);

    // Scratch is ephemeral/private and excluded from session saves
    const saved = store.saveLifetime('session');
    const restored = new WorldStore();
    restored.table(DoorBehavior.stateTable);
    restored.loadLifetime('session', saved);
    expect(restored.table(DoorBehavior.stateTable).get(d1)?.key).toBe('red');

    // ProcedureRegistry deterministic ProcId dispatch (sync & async)
    const registry = new ProcedureRegistry();
    const addScore = defineProcedure<{ delta: number }, number>({
      name: 'score.add',
      savePolicy: 'allow',
      run: (_ctx, args) => args.delta * 10,
    });
    const asyncFetch = defineProcedure<void, string>({
      name: 'net.fetchTitle',
      savePolicy: 'defer',
      run: async () => 'Episode 1',
    });

    const id1 = registry.register(addScore);
    const id2 = registry.register(asyncFetch);
    expect(id1).toBe(0);
    expect(id2).toBe(1);
    expect(registry.invokeById<number>(id1, store, { delta: 3 })).toBe(30);
    return Promise.resolve(registry.invokeById<string>(id2, store)).then((title) => {
      expect(title).toBe('Episode 1');
    });
  });

  it('resolves priority & consume rules in ActionMapStack', () => {
    const input = new HeadlessInputDevice();
    const stack = new ActionMapStack();

    stack.push({
      id: 'gameplay',
      priority: 10,
      bindings: [
        { action: 'Fire', sources: [{ type: 'mouseButton', button: 0 }, { type: 'key', code: 'Space' }] },
        { action: 'MoveX', sources: [{ type: 'keyAxis', positive: 'KeyD', negative: 'KeyA' }] },
      ],
    });

    stack.push({
      id: 'dialogue',
      priority: 20,
      bindings: [
        // Consumes Space so gameplay Fire doesn't trigger while advancing dialogue,
        // while MoveX still passes through!
        { action: 'DialogueAdvance', sources: [{ type: 'key', code: 'Space' }], consume: true },
      ],
    });

    input.setKey('Space', true);
    input.setKey('KeyD', true);
    stack.update(input);

    expect(stack.isDown('DialogueAdvance')).toBe(true);
    expect(stack.justPressed('DialogueAdvance')).toBe(true);
    expect(stack.isDown('Fire')).toBe(false);
    expect(stack.axis('MoveX')).toBe(1);

    // Push modal pause menu with consumeAll: true
    stack.push({
      id: 'pause',
      priority: 100,
      consumeAll: true,
      bindings: [{ action: 'Resume', sources: [{ type: 'key', code: 'Escape' }] }],
    });
    stack.update(input);
    expect(stack.isDown('DialogueAdvance')).toBe(false);
    expect(stack.justReleased('DialogueAdvance')).toBe(true);
    expect(stack.axis('MoveX')).toBe(0);
  });

  it('catches a browser click whose press and release land between two frames', () => {
    const win = new EventTarget();
    vi.stubGlobal('window', win);
    vi.stubGlobal('document', new EventTarget());
    try {
      const canvas = Object.assign(new EventTarget(), {
        getBoundingClientRect: () => ({ left: 0, top: 0 }),
      }) as unknown as HTMLCanvasElement;
      const input = new WebInputDevice(canvas);
      const stack = new ActionMapStack();
      stack.push({ id: 'gameplay', priority: 0, bindings: [{ action: 'Fire', sources: [{ type: 'mouseButton', button: 0 }] }] });

      // A slow frame: both DOM events arrive before the next update.
      const mouse = (target: EventTarget, type: string) =>
        target.dispatchEvent(Object.assign(new Event(type), { button: 0, clientX: 5, clientY: 5 }));
      mouse(canvas, 'mousedown');
      mouse(win, 'mouseup');
      stack.update(input);

      expect(input.isMouseButtonDown(0)).toBe(false);
      expect(stack.justPressed('Fire')).toBe(true);
      input.endFrame();
      stack.update(input);
      expect(stack.justPressed('Fire')).toBe(false);
      input.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('catches a press and release within one frame in ActionMapStack', () => {
    const input = new HeadlessInputDevice();
    const stack = new ActionMapStack();
    stack.push({
      id: 'gameplay',
      priority: 10,
      bindings: [
        { action: 'Use', sources: [{ type: 'key', code: 'KeyE' }] },
        { action: 'Fire', sources: [{ type: 'mouseButton', button: 0 }] },
      ],
    });
    stack.push({
      id: 'menu',
      priority: 20,
      bindings: [{ action: 'Confirm', sources: [{ type: 'mouseButton', button: 0 }] }],
    });

    input.setKey('KeyE', true);
    input.setKey('KeyE', false);
    input.setMouseButton(0, true);
    input.setMouseButton(0, false);
    stack.update(input);
    expect(stack.isDown('Use')).toBe(false);
    expect(stack.justPressed('Use')).toBe(true);
    expect(stack.justReleased('Use')).toBe(true);
    // The menu consumes the click, so the event reaches Confirm and not Fire.
    expect(stack.justPressed('Confirm')).toBe(true);
    expect(stack.justPressed('Fire')).toBe(false);
    input.endFrame();

    stack.update(input);
    expect(stack.justPressed('Use')).toBe(false);
    expect(stack.justReleased('Use')).toBe(false);
    input.endFrame();

    // A second update before endFrame does not count the same press again.
    input.setKey('KeyF', true);
    stack.push({ id: 'extra', priority: 0, bindings: [{ action: 'Flash', sources: [{ type: 'key', code: 'KeyF' }] }] });
    stack.update(input);
    expect(stack.justPressed('Flash')).toBe(true);
    stack.update(input);
    expect(stack.justPressed('Flash')).toBe(false);
    input.setKey('KeyF', false);
    input.endFrame();

    // A second key of an action already held is not a new press, and releasing one of two is not a release.
    stack.push({
      id: 'boost',
      priority: 0,
      bindings: [{ action: 'Boost', sources: [{ type: 'key', code: 'ShiftLeft' }, { type: 'key', code: 'ShiftRight' }] }],
    });
    input.setKey('ShiftLeft', true);
    stack.update(input);
    expect(stack.justPressed('Boost')).toBe(true);
    input.endFrame();
    input.setKey('ShiftRight', true);
    stack.update(input);
    expect(stack.justPressed('Boost')).toBe(false);
    input.endFrame();
    input.setKey('ShiftLeft', false);
    stack.update(input);
    expect(stack.justReleased('Boost')).toBe(false);
    input.endFrame();
    input.setKey('ShiftRight', false);
    stack.update(input);
    expect(stack.justReleased('Boost')).toBe(true);
    input.endFrame();

    // Auto-repeat of a held key is not a new press.
    input.setKey('KeyE', true);
    stack.update(input);
    input.endFrame();
    input.setKey('KeyE', true);
    stack.update(input);
    expect(stack.isDown('Use')).toBe(true);
    expect(stack.justPressed('Use')).toBe(false);
    input.endFrame();

    input.setKey('KeyE', false);
    input.setKey('KeyE', true);
    input.setMasked(true);
    stack.update(input);
    expect(stack.justPressed('Use')).toBe(false);
  });

  it('queries BoxIndex with stamp deduplication, masks (removed/clear/glass), and raycasts', () => {
    const boxes = [
      { min: [0, 0, 0], max: [2, 2, 2] }, // 0: solid wall
      { min: [5, 0, 0], max: [7, 2, 2] }, // 1: glass window
      { min: [10, 0, 0], max: [12, 2, 2] }, // 2: far solid wall
      { min: [0, 0, 10], max: [8, 2, 12] }, // 3: wide box spanning multiple cells
    ];

    expect(rayBox([-2, 1, 1], [1, 0, 0], boxes[0]!)).toBeCloseTo(2, 5);

    const index = new BoxIndex(boxes, 2);
    index.letSightThrough(1);

    // Wide box 3 spans multiple cells but is deduplicated once in ascending order
    const count = index.gather(4, 11, 5);
    expect(Array.from(index.found.subarray(0, count))).toEqual([3]);

    // Ray from x=-2 hits box 0 at distance 2
    expect(index.ray([-2, 1, 1], [1, 0, 0], false)).toBeCloseTo(2, 5);
    expect(index.lastHitIndex).toBe(0);

    // Let rays through box 0 (clear) -> non-sight shot hits glass box 1 at distance 7
    index.letRaysThrough(0);
    expect(index.ray([-2, 1, 1], [1, 0, 0], false)).toBeCloseTo(7, 5);
    expect(index.lastHitIndex).toBe(1);

    // Sight ray passes through glass box 1 and hits box 2 at distance 12
    expect(index.ray([-2, 1, 1], [1, 0, 0], true)).toBeCloseTo(12, 5);
    expect(index.lastHitIndex).toBe(2);

    // Removing box 2 causes sight ray to miss
    index.remove(2);
    expect(index.ray([-2, 1, 1], [1, 0, 0], true)).toBe(Infinity);
  });

  it('drives FixedLoop accumulator + interpolation alpha and defineGame', () => {
    const loop = new FixedLoop({ hz: 20 }); // 50ms fixed step
    let ticks = 0;
    const res1 = loop.step(0.075, () => {
      ticks += 1;
    });
    expect(res1.ticks).toBe(1);
    expect(ticks).toBe(1);
    expect(res1.alpha).toBeCloseTo(0.5, 5);

    const app = defineGame({
      title: 'Test Game',
      loop: { hz: 60 },
      onFixedTick: (g) => {
        const res = g.store.resource(defineResource('Counter', { n: t.i32(0) }));
        res.set({ n: res.get().n + 1 });
      },
    });
    app.stepFrame(1 / 30); // 2 ticks at 60Hz
    expect(app.loop.totalTicks).toBe(2);
  });

  it('passes on the language the runner asks for, once the game has started', () => {
    const calls: string[] = [];
    const app = defineGame({
      onInit: () => calls.push('init'),
      onLocaleChange: (_app, locale) => calls.push(locale),
    });
    app.requestLocale('en');
    expect(calls).toEqual([]);
    app.stepFrame(0);
    app.requestLocale('ja');
    expect(calls).toEqual(['init', 'en', 'ja']);
  });

  it('hands the runner HAL to onInit and renders paused frames without ticks', () => {
    const hal = createNativeHal();
    const seen: { hal: unknown; frameDts: number[] } = { hal: null, frameDts: [] };
    const app = defineGame({
      onInit: (g) => {
        seen.hal = g.hal;
      },
      onRender: (_g, _alpha, frameDt) => {
        seen.frameDts.push(frameDt);
      },
    });

    const stop = app.run(hal);
    expect(seen.hal).toBe(hal);

    const win = hal.window as HeadlessWindowSurface;
    win.stepFrame(0);
    win.stepFrame(1000 / 60);
    expect(app.loop.totalTicks).toBe(2);

    app.paused = true;
    win.stepFrame(2000 / 60);
    expect(app.loop.totalTicks).toBe(2);
    expect(seen.frameDts.at(-1)).toBe(0);

    app.stepFrame(app.loop.fixedDt, hal);
    expect(app.loop.totalTicks).toBe(3);
    expect(app.frameCount).toBe(4);
    stop();
    hal.destroy();
  });

  it('lets the platform draw over the game before the frame is presented, with its input still there', () => {
    const hal = createNativeHal();
    const calls: string[] = [];
    const app = defineGame({ onRender: () => calls.push('game') });
    (hal.input as HeadlessInputDevice).setKey('F12', true);

    app.stepFrame(0, hal, {
      pumpCallbacks: () => {},
      shouldMaskInput: () => false,
      requiresContinuousPresent: () => false,
      drawOverlay: () => {
        calls.push(`overlay ${(hal.gpu as HeadlessGpuDevice).presentCount} ${hal.input.getFrameEvents().length}`);
      },
    });

    expect(calls).toEqual(['game', 'overlay 0 1']);
    expect((hal.gpu as HeadlessGpuDevice).presentCount).toBe(1);
    hal.destroy();
  });
});

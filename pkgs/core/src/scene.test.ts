import { describe, expect, it } from 'vitest';
import {
  Hierarchy,
  PrefabRegistry,
  ProcedureRegistry,
  Transform,
  WorldStore,
  defineBehavior,
  defineGame,
  defineProcedure,
  defineTable,
  mountScene,
  t,
  validateSceneConstraints,
  type SceneDefinition,
  type SceneEntityDef,
} from './index.ts';

describe('@periberri/core — Scene Tree, Prefab Loader & Constraint Validation', () => {
  const Health = defineTable('Health', { hp: t.f32(100), maxHp: t.f32(100) }, { lifetime: 'session' });
  const RigidBody = defineTable('RigidBody', { mass: t.f32(1) }, { lifetime: 'scene' });

  const GuardBehavior = defineBehavior({
    name: 'GuardBehavior',
    use: { hp: Health, body: RigidBody },
    state: { alertRadius: t.f32(10), mounted: t.bool(false) },
    onMount(self) {
      self.mounted = true;
    },
  });
  const vocabulary = { tables: [Health, RigidBody], behaviors: [GuardBehavior] };

  it('mounts unified entryScene with prefabs, topological Hierarchy (child before parent), behaviors, and onEnter', () => {
    const store = new WorldStore();
    const prefabs = new PrefabRegistry();
    prefabs.register({
      name: 'GuardPrefab',
      transform: { x: 10, y: 0, z: 0 },
      components: {
        Health: { hp: 120, maxHp: 120 },
        RigidBody: { mass: 75 },
      },
      behaviors: {
        GuardBehavior: { alertRadius: 15 },
      },
    });

    const procs = new ProcedureRegistry();
    let enteredWith: Record<string, unknown> | undefined;
    procs.register(
      defineProcedure<{ chapter: string }, string>({
        name: 'scene.startChapter',
        run: (_ctx, args) => {
          enteredWith = args;
          return `started:${args.chapter}`;
        },
      }),
    );

    const scene: SceneDefinition = {
      id: 'courtyard',
      ui: ['HudOverlay', { id: 'Minimap', zOrder: 2 }],
      onEnter: { proc: 'scene.startChapter', args: { chapter: 'ch01' } },
      entities: [
        // Intentionally placed BEFORE its parent to verify topological sort!
        {
          name: 'sword',
          parent: 'guard',
          socket: 7,
          transform: { x: 1, y: 2, z: 0 },
        },
        {
          name: 'guard',
          prefab: 'GuardPrefab',
          transform: { x: 5, y: 1, z: 3 },
          components: {
            Health: { hp: 80 }, // override prefab default 120
          },
        },
      ],
    };

    const validation = validateSceneConstraints(scene, { ...vocabulary, procedures: procs }, prefabs);
    expect(validation.valid).toBe(true);
    expect(validation.errors).toHaveLength(0);

    const mounted = mountScene(store, scene, prefabs, {
      ...vocabulary,
      procedures: procs,
    });

    expect(mounted.sceneId).toBe('courtyard');
    expect(mounted.onEnterResult).toBe('started:ch01');
    expect(enteredWith).toEqual({ chapter: 'ch01' });

    const guardId = mounted.byName.get('guard')!;
    const swordId = mounted.byName.get('sword')!;
    expect(guardId).toBeGreaterThan(0);
    expect(swordId).toBeGreaterThan(0);

    // Hierarchy topologically sorted: parent depth 0 precedes child depth 1
    const hier = store.table(Hierarchy);
    expect(hier.rowOf(guardId)).toBeLessThan(hier.rowOf(swordId));
    expect(hier.get(swordId)?.parent).toBe(guardId);
    expect(hier.get(swordId)?.socketId).toBe(7);
    expect(hier.get(swordId)?.depth).toBe(1);

    // World transform propagated through parent -> child
    const swordXform = store.table(Transform).get(swordId)!;
    expect(swordXform.wx).toBeCloseTo(6, 4);
    expect(swordXform.wy).toBeCloseTo(3, 4);
    expect(swordXform.wz).toBeCloseTo(3, 4);

    // Prefab + override merged cleanly and onMount executed
    expect(store.table(Health).get(guardId)?.hp).toBe(80);
    expect(store.table(Health).get(guardId)?.maxHp).toBe(120);
    expect(store.table(GuardBehavior.stateTable).get(guardId)?.alertRadius).toBe(15);
    expect(store.table(GuardBehavior.stateTable).get(guardId)?.mounted).toBe(true);
  });

  it('statically catches missing RequireComponent dependencies, unknown prefabs, and cycles', () => {
    const brokenScene: SceneDefinition = {
      id: 'broken',
      entities: [
        {
          name: 'badGuard',
          components: { Health: { hp: 50 } }, // Missing RigidBody required by GuardBehavior!
          behaviors: { GuardBehavior: {} },
        },
        {
          name: 'loopA',
          parent: 'loopB',
        },
        {
          name: 'loopB',
          parent: 'loopA',
        },
        {
          name: 'missingPrefabEntity',
          prefab: 'DoesNotExist',
        },
      ],
    };

    const res = validateSceneConstraints(brokenScene, vocabulary);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.kind === 'missing-component' && e.missingComponent === 'RigidBody')).toBe(true);
    expect(res.errors.some((e) => e.kind === 'hierarchy-cycle')).toBe(true);
    expect(res.errors.some((e) => e.kind === 'missing-prefab')).toBe(true);
  });

  it('refuses to mount a scene that names something its game does not define', () => {
    const mount = (entity: SceneEntityDef) => () =>
      mountScene(new WorldStore(), { id: 'broken', entities: [entity] }, new PrefabRegistry(), vocabulary);

    expect(mount({ name: 'a', components: { Helth: { hp: 1 } } })).toThrow('unknown component "Helth"');
    expect(mount({ name: 'a', behaviors: { Gaurd: {} } })).toThrow('unknown behavior "Gaurd"');
    expect(mount({ name: 'a', components: { Health: { hitPoints: 1 } } })).toThrow('"Health.hitPoints", which does not exist');
    expect(mount({ name: 'a', components: { Health: { hp: 'full' } } })).toThrow('"full", which is not a number');
    expect(mount({ name: 'a', transform: { x: '3' as unknown as number } })).toThrow('"Transform.x"');
    expect(mount({ name: 'a', prefab: 'Nothing' })).toThrow('unknown prefab "Nothing"');
    expect(mount({ name: 'a', parent: 'nobody' })).toThrow('unknown parent "nobody"');
  });

  it('refuses two entities of one name, and an onEnter no procedure answers to', () => {
    const collectErrors = (scene: Omit<SceneDefinition, 'id'>) =>
      validateSceneConstraints({ id: 's', ...scene }, vocabulary).errors.map(({ kind }) => kind);
    expect(collectErrors({ entities: [{ name: 'a' }, { name: 'a' }] })).toEqual(['duplicate-name']);
    expect(collectErrors({ entities: [], onEnter: { proc: 'start' } })).toEqual(['unknown-procedure']);
  });

  it('spawns nothing when a scene does not mount', () => {
    const store = new WorldStore();
    expect(() => mountScene(store, { id: 's', entities: [{}, { components: { Nope: {} } }] })).toThrow();
    expect(store.entityCount).toBe(0);
  });

  it('refuses a prefab that contains itself', () => {
    const prefabs = new PrefabRegistry();
    prefabs.register({ name: 'A', children: [{ prefab: 'B' }] });
    prefabs.register({ name: 'B', children: [{ prefab: 'A' }] });
    expect(() => mountScene(new WorldStore(), { id: 's', entities: [{ prefab: 'A' }] }, prefabs)).toThrow('A > B > A');
  });

  it('leaves out entities and UI layers that are not enabled, with everything under them', () => {
    const mounted = mountScene(new WorldStore(), {
      id: 's',
      ui: ['Hud', { id: 'Map', enabled: false }],
      entities: [
        { name: 'grandchild', parent: 'child' },
        { name: 'child', parent: 'off' },
        { name: 'off', enabled: false },
        { name: 'on' },
      ],
    });
    expect([...mounted.byName.keys()]).toEqual(['on']);
    expect(mounted.ui).toEqual(['Hud']);
  });

  it('opens the entry scene of a game before onInit, and swaps it for another', () => {
    const seen: (string | undefined)[] = [];
    const game = defineGame({
      tables: [Health],
      onInit: (app) => seen.push(app.scene?.sceneId),
    });
    game.loadScenes({
      entry: 'first',
      scenes: [
        { id: 'first', entities: [{ components: { Health: { hp: 1 } } }, { components: { Health: { hp: 2 } } }] },
        { id: 'second', entities: [{ components: { Health: { hp: 3 } } }] },
      ],
      prefabs: [],
    });
    game.stepFrame(0);
    expect(seen).toEqual(['first']);
    expect(game.store.table(Health).count).toBe(2);

    game.openScene('second');
    expect(game.store.table(Health).count).toBe(1);
    expect(game.store.entityCount).toBe(1);
    expect(() => game.openScene('third')).toThrow('No scene "third"');
  });

  describe('editScene', () => {
    const openGame = (entities: readonly SceneEntityDef[], onSceneEdit?: () => void) => {
      const game = defineGame({ ...vocabulary, onSceneEdit });
      game.loadScenes({ entry: 'yard', scenes: [{ id: 'yard', entities }], prefabs: [] });
      game.stepFrame(0);
      const entity = (name: string) => game.scene!.byName.get(name)!;
      return { game, entity, place: (name: string) => game.store.table(Transform).get(entity(name))! };
    };
    const box = { id: 'b', name: 'Box', transform: { x: 1, y: 2 }, components: { Health: { hp: 5 } } };

    it('writes the edited values and leaves what the game has changed', () => {
      let edits = 0;
      const { game, entity, place } = openGame([box, { id: 'l', name: 'Lid', parent: 'Box' }], () => edits++);
      const before = entity('Box');
      game.store.table(Transform).set(before, { y: 50 });
      game.store.table(Health).set(before, { hp: 3 });

      game.editScene({ id: 'yard', entities: [{ ...box, transform: { x: 9, y: 2 } }, { id: 'l', name: 'Lid', parent: 'Box' }] });
      expect(entity('Box')).toBe(before);
      expect(place('Box')).toMatchObject({ x: 9, y: 50 });
      expect(place('Lid').wx).toBe(9);
      expect(game.store.table(Health).get(before)!.hp).toBe(3);
      expect(edits).toBe(1);

      game.editScene({ id: 'yard', entities: [{ ...box, transform: { y: 2 } }, { id: 'l', name: 'Lid', parent: 'Box' }] });
      expect(place('Box').x).toBe(0);
    });

    it('tells the game only of edits that change its entities', () => {
      let edits = 0;
      const { game } = openGame([box], () => edits++);
      game.editScene({ id: 'yard', ui: ['Hud'], entities: [{ ...box, transform: { y: 2, x: 1 } }] });
      expect(game.scene!.ui).toEqual(['Hud']);
      expect(edits).toBe(0);
    });

    it('adds, removes, renames and moves entities to another parent', () => {
      const { game, entity, place } = openGame([box, { id: 'o', name: 'Old' }]);
      const kept = entity('Box');
      const { entityCount } = game.store;
      game.editScene({
        id: 'yard',
        entities: [
          { id: 'n', name: 'New', transform: { x: 10 } },
          { ...box, name: 'Crate', parent: 'New' },
        ],
      });
      expect(game.store.entityCount).toBe(entityCount);
      expect([...game.scene!.byName.keys()].sort()).toEqual(['Crate', 'New']);
      expect(game.scene!.entities).toEqual([entity('New'), kept]);
      expect(place('Crate').wx).toBe(11);
      expect(game.scene!.byPath).toEqual(new Map([['n', entity('New')], ['b', kept]]));
    });

    it('attaches and detaches components and behaviors', () => {
      const { game, entity } = openGame([box]);
      const guard = { ...box, components: { ...box.components, RigidBody: {} }, behaviors: { GuardBehavior: { alertRadius: 4 } } };
      game.editScene({ id: 'yard', entities: [guard] });
      expect(game.store.table(GuardBehavior.stateTable).get(entity('Box'))).toEqual({ alertRadius: 4, mounted: true });
      game.editScene({ id: 'yard', entities: [box] });
      expect(GuardBehavior.has(game.store, entity('Box'))).toBe(false);
      expect(game.store.table(RigidBody).count).toBe(0);
    });

    it('refuses a version that cannot be mounted, and keeps the scene', () => {
      const { game, place } = openGame([box]);
      const broken = { ...box, transform: { x: 7 }, parent: 'Nobody' };
      expect(() => game.editScene({ id: 'yard', entities: [broken] })).toThrow('unknown parent "Nobody"');
      expect(place('Box').x).toBe(1);
      expect(() => game.editScene({ id: 'other', entities: [] })).toThrow('No scene "other"');
    });
  });
});

import { describe, expect, it } from 'vitest';
import { Transform } from './hierarchy.ts';
import { defineBehavior } from './behavior.ts';
import { bindResource, bindRow, rowClass } from './row.ts';
import { defineResource, defineTable, t, WorldStore } from './store.ts';

const Body = defineTable('Body', { name: t.str(''), mass: t.f64(1), awake: t.bool(true) }, { lifetime: 'session' });

describe('bindRow', () => {
  it('follows its entity as rows move and the table grows', () => {
    const store = new WorldStore();
    const [first, second] = [store.spawn(), store.spawn()];
    store.table(Body).insert(first, { name: 'first' });
    store.table(Body).insert(second, { name: 'second' });
    const row = bindRow(store, Body, second);
    store.table(Body).remove(first);
    for (let i = 0; i < 100; i++) store.table(Body).insert(store.spawn());

    expect(row.name).toBe('second');
    const tick = store.advanceTick();
    Object.assign(row, { mass: 0.2, awake: false });
    expect(store.table(Body).get(second)).toEqual({ name: 'second', mass: 0.2, awake: false });
    expect(store.getChangedTick(Body)).toBe(tick);
  });

  it('throws once the row is gone', () => {
    const store = new WorldStore();
    const entity = store.spawn();
    store.table(Body).insert(entity);
    const row = bindRow(store, Body, entity);
    store.despawn(entity);
    expect(() => row.mass).toThrow('no row in "Body"');
  });

  it('keeps an f64 through a save', () => {
    const store = new WorldStore();
    const entity = store.spawn();
    store.table(Body).insert(entity, { mass: 0.1 });
    const restored = new WorldStore();
    restored.table(Body);
    restored.loadLifetime('session', store.saveLifetime('session'));
    expect(restored.table(Body).get(entity)?.mass).toBe(0.1);
  });
});

describe('rowClass', () => {
  it('lets a game add properties made from the columns', () => {
    const Place = defineTable('Place', { x: t.f64(0), z: t.f64(0) });
    class PlaceRow extends rowClass(Place) {
      get at(): [number, number] {
        return [this.x, this.z];
      }
      set at([x, z]: [number, number]) {
        this.x = x;
        this.z = z;
      }
    }
    const store = new WorldStore();
    const entity = store.spawn();
    store.table(Place).insert(entity);
    Object.assign(new PlaceRow(store, entity), { at: [3, 4] });
    expect(store.table(Place).get(entity)).toEqual({ x: 3, z: 4 });
  });
});

describe('bindResource', () => {
  it('reads and writes the resource', () => {
    const Clock = defineResource('Clock', { seconds: t.f64(0) });
    const store = new WorldStore();
    const clock = bindResource(store, Clock);
    clock.seconds += 2;
    expect(store.resource(Clock).get()).toEqual({ seconds: 2 });
    store.resource(Clock).reset();
    expect(clock.seconds).toBe(0);
  });
});

describe('a behavior on a table of its own', () => {
  it('ticks the rows other code put into the table', () => {
    const store = new WorldStore();
    const Age = defineTable('Age', { years: t.i32(0) });
    const Aging = defineBehavior({
      state: Age,
      onEach(self) {
        self.years++;
      },
    });
    const entity = store.spawn();
    store.table(Transform).insert(entity);
    store.table(Age).insert(entity, { years: 4 });
    Aging.tick(store, 1);
    expect(Aging.name).toBe('Age');
    expect(store.table(Age).get(entity)).toEqual({ years: 5 });
  });
});

describe('a tick whose rows come and go', () => {
  it('runs every row that was there and is still there, once', () => {
    const store = new WorldStore();
    const ran: number[] = [];
    const Fuse = defineBehavior({
      name: 'Fuse',
      state: { left: t.i32(1) },
      onEach(self, _dt, ctx) {
        ran.push(self.entity);
        if (self.left > 0) return;
        ctx.store.despawn(self.entity);
        Fuse.attach(ctx.store, ctx.store.spawn(), {}, { autoAttachRequired: true });
      },
    });
    const entities = [0, 1, 0, 1].map((left) => {
      const entity = store.spawn();
      store.table(Transform).insert(entity);
      Fuse.attach(store, entity, { left });
      return entity;
    });
    Fuse.tick(store, 1);
    expect(ran).toEqual(entities);
  });
});

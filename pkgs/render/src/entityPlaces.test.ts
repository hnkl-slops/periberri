import { afterEach, describe, expect, it } from 'vitest';
import { PrefabRegistry, WorldStore, mountScene, propagateTransforms, type SceneDefinition } from '@periberri/core';
import { hasSpriteRects, outlineEntity, pickEntities, recordSpriteRects } from './entityPlaces.ts';
import { PerspectiveCamera3D } from './scene3d.ts';

const SCENE: SceneDefinition = {
  id: 'yard',
  entities: [
    { id: 'near', name: 'Near', prefab: 'shelf', transform: { z: -5 } },
    { id: 'far', name: 'Far', transform: { z: -20, sx: 12, sy: 12 } },
    { id: 'behind', name: 'Behind', transform: { x: 3, z: 10 } },
  ],
};

function openYard() {
  const prefabs = new PrefabRegistry();
  prefabs.register({ name: 'shelf', children: [{ transform: { x: -1 } }, { transform: { x: 1 } }] });
  const store = new WorldStore();
  const scene = mountScene(store, SCENE, prefabs);
  const camera = new PerspectiveCamera3D(90);
  camera.aspect = 1;
  camera.updateCameraMatrices();
  return { store, scene, camera };
}

describe('the places of entities in a 3D scene', () => {
  it('finds the instance that a part of a prefab belongs to, and what is behind it', () => {
    const { store, scene, camera } = openYard();
    // The left part is one unit wide, a unit to the left and 4.5 away: from -1.5 to -0.5.
    expect(pickEntities(store, scene, camera, 0.5 - 1 / 9, 0.5)).toEqual(['near', 'far']);
    expect(pickEntities(store, scene, camera, 0.5, 0.5)).toEqual(['far']);
    expect(pickEntities(store, scene, camera, 0.02, 0.02)).toEqual([]);
  });

  it('puts one box round all parts of a prefab', () => {
    const { store, scene, camera } = openYard();
    const { lines, center } = outlineEntity(store, scene, 'near', camera)!;
    expect(lines).toHaveLength(12);
    expect(center[0]).toBeCloseTo(0.5);
    expect(Math.min(...lines.map(([x]) => x))).toBeCloseTo(0.5 - 1.5 / 4.5 / 2);
    expect(outlineEntity(store, scene, 'near/0', camera)!.center[0]).toBeCloseTo(0.4);
  });

  it('points to the side that an entity behind the camera is on', () => {
    const { store, scene, camera } = openYard();
    const { lines, center } = outlineEntity(store, scene, 'behind', camera)!;
    expect(lines).toEqual([]);
    expect(center[0]).toBeGreaterThan(1);
  });

  it('knows nothing of entities that are not in the scene', () => {
    const { store, scene, camera } = openYard();
    expect(outlineEntity(store, scene, 'group-ui', camera)).toBeNull();
    store.despawn(scene.byPath.get('far')!);
    propagateTransforms(store);
    expect(outlineEntity(store, scene, 'far', camera)).toBeNull();
    expect(pickEntities(store, scene, camera, 0.5, 0.5)).toEqual([]);
  });
});

describe('the places of entities in a 2D game', () => {
  const pass = {};
  afterEach(() => recordSpriteRects(pass, new Map()));

  it('are those of their sprites, the front one first', () => {
    const { store, scene } = openYard();
    expect(hasSpriteRects()).toBe(false);
    recordSpriteRects(
      pass,
      new Map([
        [scene.byPath.get('far')!, { left: 0, top: 0, right: 0.5, bottom: 0.5 }],
        [scene.byPath.get('near')!, { left: 0.2, top: 0.2, right: 0.4, bottom: 0.4 }],
      ]),
    );
    expect(hasSpriteRects()).toBe(true);
    expect(pickEntities(store, scene, null, 0.3, 0.3)).toEqual(['near', 'far']);
    expect(pickEntities(store, scene, null, 0.1, 0.1)).toEqual(['far']);
    expect(outlineEntity(store, scene, 'near', null)!.center[1]).toBeCloseTo(0.3);
    expect(outlineEntity(store, scene, 'behind', null)).toBeNull();
  });
});

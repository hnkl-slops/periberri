import { describe, expect, it } from 'vitest';
import { WorldStore, mountScene, propagateTransforms, Transform, type SceneDefinition } from '@periberri/core';
import { MeshNode3D, PointLightNode3D } from './scene3d.ts';
import { Mesh3D, SceneView3D, sceneTables3D } from './sceneView3d.ts';

const SCENE: SceneDefinition = {
  id: 'room',
  entities: [
    { name: 'Sky', components: { Environment3D: { background: '#ff0000', fogFar: 50, sunX: 0, sunY: 2, sunZ: 0 } } },
    { name: 'Rig', transform: { x: 10 } },
    { name: 'Eye', parent: 'Rig', transform: { y: 2, ry: Math.PI / 2 }, components: { Camera3DLens: { fov: 40 } } },
    { name: 'Lamp', parent: 'Rig', transform: { z: 3 }, components: { PointLight3D: { reach: 4 } } },
    { name: 'Box', parent: 'Rig', transform: { y: 1, sx: 2 }, components: { Mesh3D: { color: '#00ff00' } } },
  ],
};

function openRoom() {
  const store = new WorldStore();
  const { byName } = mountScene(store, SCENE, undefined, { tables: sceneTables3D });
  const view = new SceneView3D(store);
  view.sync();
  return { store, view, box: byName.get('Box')! };
}

describe('SceneView3D', () => {
  it('draws what the scene holds, at the place its parents give it', () => {
    const { view } = openRoom();
    expect(view.scene.backgroundColor).toEqual([1, 0, 0, 1]);
    expect(view.scene.fog?.far).toBe(50);
    expect(view.scene.sunDirection).toEqual([0, 1, 0]);

    const mesh = view.scene.children.find((node) => node instanceof MeshNode3D)!;
    expect(mesh.material.color).toEqual([0, 1, 0]);
    view.scene.updateMatrixWorld();
    expect([...mesh.worldMatrix.slice(12, 15)]).toEqual([10, 1, 0]);
    expect(mesh.worldMatrix[0]).toBe(2);

    const light = view.scene.children.find((node) => node instanceof PointLightNode3D)!;
    expect(light.reach).toBe(4);
    expect([...light.getWorldPosition()]).toEqual([10, 0, 3]);

    view.camera.updateCameraMatrices();
    expect(view.camera.fovDeg).toBe(40);
    expect([...view.camera.getWorldPosition()]).toEqual([10, 2, 0]);
    expect(view.camera.getWorldDirection()[0]).toBeCloseTo(-1);
  });

  it('follows changes and despawned entities', () => {
    const { store, view, box } = openRoom();
    const meshes = () => view.scene.children.filter((node) => node instanceof MeshNode3D);
    store.advanceTick();
    store.table(Transform).set(box, { y: 7 });
    store.table(Mesh3D).set(box, { color: '#0000ff' });
    propagateTransforms(store);
    view.sync();
    view.scene.updateMatrixWorld();
    expect(meshes()[0]!.worldMatrix[13]).toBe(7);
    expect(meshes()[0]!.material.color).toEqual([0, 0, 1]);

    store.despawn(box);
    view.sync();
    expect(meshes()).toEqual([]);
  });

  it('refuses shapes and colors that do not exist', () => {
    const { store, view, box } = openRoom();
    store.table(Mesh3D).set(box, { shape: 'cone' });
    expect(() => view.sync()).toThrow('Mesh3D has no shape "cone"');
    store.table(Mesh3D).set(box, { shape: 'box', color: 'red' });
    expect(() => view.sync()).toThrow('"red" is not a #rrggbb color');
  });
});

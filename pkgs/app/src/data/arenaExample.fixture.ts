import path from 'node:path';
import { readProjectScenes } from '@periberri/builder/projectScenes';
import { PrefabRegistry } from '@periberri/core';

const ARENA_DIR = path.resolve(import.meta.dirname, '../../../../examples/04-mini-arena');

const bundle = readProjectScenes(ARENA_DIR, 'content/main/scenes/arena.scene.yaml')!;

/** The scene of example 04, as its file has it. */
export const arenaScene = bundle.scenes[0]!;

export function createArenaPrefabs(): PrefabRegistry {
  const prefabs = new PrefabRegistry();
  for (const prefab of bundle.prefabs) prefabs.register(prefab);
  return prefabs;
}

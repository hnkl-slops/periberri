import { ProjectIndex, type NamedPlace, type ProjectMetadata } from '@periberri/builder/projectIndex';
import type { SceneVocabulary } from '@periberri/builder/sceneVocabulary';
import { useMemo } from 'react';
import { useSnapshot } from 'valtio';
import { studioStore, type StudioState } from '../../state/studioStore.ts';
import { NameIndex } from './nameIndex.ts';
import { applyRuntimeVocabulary } from './vocabulary.ts';

const indexes = new WeakMap<StudioState['project'], { readonly project: ProjectIndex; readonly names: NameIndex }>();

function getIndexes({ project }: StudioState) {
  const known = indexes.get(project) ?? { project: new ProjectIndex(), names: new NameIndex() };
  indexes.set(project, known);
  return known;
}

export const getNameIndex = (state: StudioState): NameIndex => getIndexes(state).names;

/** What the files of the open project define now, with the edits that are not saved. */
export function getProjectMetadata(state: StudioState): ProjectMetadata {
  const index = getIndexes(state).project;
  index.update(state.project.files);
  return index.metadata;
}

export function useProjectMetadata(): ProjectMetadata {
  const { files } = useSnapshot(studioStore).project;
  return useMemo(() => getProjectMetadata(studioStore), [files]);
}

/**
 * The names of the procedures that a scene can call. Those are the ones that the game has registered, through `procedures`
 * of `defineGame` or while it runs. Before its preview has started, they are all that the code defines.
 */
export function listCallableProcedures({ runtimeProcedures }: Pick<StudioState, 'runtimeProcedures'>, { procedures }: ProjectMetadata): string[] {
  return [...new Set(runtimeProcedures ?? procedures.map(({ name }) => name))].sort();
}

/** Where the ID of a scene is used: the code that opens it, and the dialogue script of the same name. */
export function findScenePlaces({ openedScenes, dialogueScenes }: ProjectMetadata, id: string): NamedPlace[] {
  return [...dialogueScenes, ...openedScenes].filter(({ name }) => name === id);
}

/** The tables, behaviors and prefabs of the open project, from its files and, once its preview has started, from the game. */
export function useSceneVocabulary(): SceneVocabulary {
  const { runtimeVocabulary } = useSnapshot(studioStore);
  const { vocabulary } = useProjectMetadata();
  return useMemo(() => applyRuntimeVocabulary(vocabulary, runtimeVocabulary), [vocabulary, runtimeVocabulary]);
}

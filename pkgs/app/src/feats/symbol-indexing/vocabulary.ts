/** Joins what the scripts of a project define with what the running game reported, so that Studio can offer real names. */

import type { SceneVocabulary, VocabularyTable } from '@periberri/builder/sceneVocabulary';
import type { RuntimeComponentMeta } from '../../types/project.ts';

/**
 * Replaces what the source text says about tables and behaviors with what the running game reported, which is what its
 * scenes are checked against. Before the game has run, the source text is all there is.
 */
export function applyRuntimeVocabulary(
  vocabulary: SceneVocabulary,
  runtime: readonly RuntimeComponentMeta[],
): SceneVocabulary {
  if (runtime.length === 0) return vocabulary;
  const describe = ({ name, fields }: RuntimeComponentMeta, known: readonly VocabularyTable[]): VocabularyTable => {
    const source = known.find((definition) => definition.name === name);
    return {
      name,
      ...(source?.place ? { place: source.place } : {}),
      fields: fields.map(({ name: key, value, min, max }) => {
        const { place, choices } = source?.fields.find((field) => field.key === key) ?? {};
        return {
          key,
          kind: typeof value as 'number' | 'boolean' | 'string',
          defaultValue: value,
          ...(min !== undefined ? { min } : {}),
          ...(max !== undefined ? { max } : {}),
          // Types are gone when the game runs, so only the source text has these.
          ...(place ? { place } : {}),
          ...(choices ? { choices } : {}),
        };
      }),
    };
  };
  return {
    tables: runtime.filter(({ kind }) => kind === 'component').map((meta) => describe(meta, vocabulary.tables)),
    behaviors: runtime
      .filter(({ kind }) => kind === 'behavior')
      .map((meta) => ({ ...describe(meta, vocabulary.behaviors), requires: meta.use, unresolvedRequires: [] })),
    resources: vocabulary.resources,
    prefabs: vocabulary.prefabs,
  };
}

/**
 * What the running game reported, with what only the source text has. A game can read a scene on its own, with tables
 * that it does not give to `defineGame`.
 */
export function addToRuntimeVocabulary(vocabulary: SceneVocabulary, runtime: readonly RuntimeComponentMeta[]): SceneVocabulary {
  if (runtime.length === 0) return vocabulary;
  const { tables, behaviors, resources, prefabs } = applyRuntimeVocabulary(vocabulary, runtime);
  const known = new Set(runtime.map(({ name }) => name));
  return {
    tables: [...tables, ...vocabulary.tables.filter(({ name }) => !known.has(name))],
    behaviors: [...behaviors, ...vocabulary.behaviors.filter(({ name }) => !known.has(name))],
    resources,
    prefabs,
  };
}

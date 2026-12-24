/**
 * Finds what a name in a `.pbtalk` script stands for. The engine leaves that to the game, so this looks for the name
 * itself: in the code and the scenes of the project, and in the paths of its assets.
 */

import type { GameNameReference } from '@periberri/dialogue/lsp';
import type { ProjectAsset } from '../../bridge/tauriBridge.ts';
import type { OpenedProject } from '../../data/studioProject.ts';
import type { NameIndex } from './nameIndex.ts';

/** A place that writes the name: a line of a text file, or an entity of the scene that is open in the Scene tab. */
export type NamePlace =
  | { kind: 'line'; path: string; line: number; column: number; text: string }
  | { kind: 'entity'; path: string; entityId: string; text: string };

export interface NameTargets {
  assets: readonly ProjectAsset[];
  places: readonly NamePlace[];
}

/** `word` for use inside a regular expression that has the `u` flag. */
function escapeForRegExp(word: string): string {
  return word.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&');
}

function findPlaces({ files, scene }: OpenedProject, index: NameIndex, name: string): NamePlace[] {
  const entities = (scene?.definition.entities ?? []).filter(({ components }) =>
    Object.values(components ?? {}).some((component) => Object.values(component ?? {}).includes(name)),
  );
  return [
    ...entities.map((entity) => ({
      kind: 'entity' as const,
      path: scene!.path,
      entityId: entity.id!,
      text: entity.name ?? entity.id!,
    })),
    ...index.find(files, name).map((line) => ({ kind: 'line' as const, ...line })),
  ];
}

/** The assets whose path has `name` as a word of its own, so that `bob` finds `bob_serious.png` but not `bobbin.png`. */
function assetsNamed(assets: readonly ProjectAsset[], name: string): ProjectAsset[] {
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeForRegExp(name)}(?![\\p{L}\\p{N}])`, 'u');
  return assets.filter(({ path }) => pattern.test(path.replace(/^content\/[^/]+\/assets\//, '')));
}

/**
 * Everything `reference` may stand for. A speaker's alias counts as the actor it names. The assets of a face or a pose
 * are those of its actor, when there are any.
 */
export function findNameTargets(
  project: OpenedProject,
  index: NameIndex,
  allAssets: readonly ProjectAsset[],
  { name, actor }: Pick<GameNameReference, 'name' | 'actor'>,
): NameTargets {
  const { speakerAliases } = project.manifest;
  const resolved = speakerAliases[name] ?? name;
  const assets = assetsNamed(allAssets, resolved);
  const ofActor = actor === undefined ? [] : assetsNamed(assets, speakerAliases[actor] ?? actor);
  return { assets: ofActor.length > 0 ? ofActor : assets, places: findPlaces(project, index, resolved) };
}

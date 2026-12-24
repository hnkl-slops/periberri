/**
 * What the files of a project define: its metadata. It is read from the sources with their own parsers and without running
 * them. Builds write it out, and Studio keeps it up to date with the texts that are being edited. What was read from each
 * file is kept, so that a change reads only the files whose text is another one now.
 */

import type { PrefabDef } from '@periberri/core';
import { parsePbtalk } from '@periberri/dialogue';
import { isSandboxPath, PREFAB_FILE_SUFFIX, UI_LAYER_FILE_SUFFIX } from './projectLayout.ts';
import { linkFields, linkVocabulary, type SceneVocabulary, type VocabularyField } from './sceneVocabulary.ts';
import { SCENE_FILE_SUFFIX } from './sceneYaml.ts';
import { readScript, type CodePlace, type ScriptName, type ScriptSymbols } from './scriptSymbols.ts';
import { readUiLayer } from './uiLayerFile.ts';
import type { UiLayer } from './uiParts.ts';
import { locateYaml } from './yamlText.ts';

export interface PrefabFile {
  readonly path: string;
  readonly prefab: PrefabDef;
}

export interface UiLayerFile {
  readonly path: string;
  readonly layer: UiLayer;
}

/** Something with a name, and where it gets it. */
export interface NamedPlace extends CodePlace {
  readonly name: string;
}

/** A component in JSX that a scene can list, and that Studio can put into a UI layer. */
export interface UiComponent extends NamedPlace {
  readonly fields: readonly VocabularyField[];
  /** The fields that it cannot do without. */
  readonly required: readonly string[];
  /** Whether it shows other parts inside. */
  readonly takesChildren: boolean;
  /** Whether an `id` and a `style` can be given to it. */
  readonly takesId: boolean;
  readonly takesStyle: boolean;
}

/** What `defineTextTag` declares. */
export interface TextTag extends NamedPlace {
  readonly args: readonly VocabularyField[];
}

/** What the files of a project define. It stays the same object until a definition changes. */
export interface ProjectMetadata {
  readonly vocabulary: SceneVocabulary;
  /** The prefab files by the name of their prefab. Those that are not YAML at the moment are left out. */
  readonly prefabs: ReadonlyMap<string, PrefabFile>;
  /** The layers of the `.ui.tsx` files by the name of their component. */
  readonly uiLayers: ReadonlyMap<string, UiLayerFile>;
  readonly procedures: readonly NamedPlace[];
  /** The tags that dialogue scripts may write as `[~name]`. */
  readonly textTags: readonly TextTag[];
  /** Exported functions and constants with a capital and the functions in objects, among which are the UI layers. */
  readonly components: readonly NamedPlace[];
  /** Those of the `components` that need nothing but plain values, so that a scene and Studio can give them. */
  readonly uiComponents: readonly UiComponent[];
  /** The scenes of the `.scene.yaml` files. */
  readonly scenes: readonly NamedPlace[];
  /** Where the code opens a scene by its ID. */
  readonly openedScenes: readonly NamedPlace[];
  /** The scenes that the dialogue scripts declare with `@scene`. */
  readonly dialogueScenes: readonly NamedPlace[];
}

/** What one file defines. It can be written as JSON. */
export type FileSymbols =
  | { readonly kind: 'script'; readonly script: ScriptSymbols; readonly layer?: UiLayer }
  | { readonly kind: 'prefab'; readonly prefab: PrefabDef }
  | { readonly kind: 'scene'; readonly scene: NamedPlace }
  | { readonly kind: 'dialogue'; readonly scenes: readonly ScriptName[] };

interface IndexedFile {
  readonly content: string;
  readonly symbols: FileSymbols | null;
}

type Files = Readonly<Record<string, { readonly path: string; readonly content: string }>>;

/** Whether a file is part of the game, which tests and the sandbox are not. */
export const isGameFile = (path: string): boolean => !isSandboxPath(path) && !/\.test\.tsx?$/.test(path);

/** Reads what a file defines: `null` for nothing, and `undefined` while its text is not complete, as when it is being typed. */
export function readFileSymbols(path: string, content: string): FileSymbols | null | undefined {
  if (/\.tsx?$/.test(path) && !path.endsWith('.d.ts')) {
    const script = readScript(content);
    if (!script) return undefined;
    if (path.endsWith(UI_LAYER_FILE_SUFFIX)) {
      const layer = readUiLayer(content);
      if (layer) return { kind: 'script', script, layer };
    }
    return Object.values(script).every((list) => list.length === 0) ? null : { kind: 'script', script };
  }
  if (path.endsWith('.pbtalk')) {
    const scenes = parsePbtalk(content).scenes.map(({ name, nameSpan }) => ({ name, line: nameSpan.line, column: nameSpan.column }));
    return { kind: 'dialogue', scenes };
  }
  const isPrefab = path.endsWith(PREFAB_FILE_SUFFIX);
  if (!isPrefab && !path.endsWith(SCENE_FILE_SUFFIX)) return null;
  const { value: contents, errors, rangeOf } = locateYaml(content);
  if (errors.length > 0) return undefined;
  if (typeof contents !== 'object' || contents === null) return null;
  const value = contents as Record<string, unknown>;
  if (isPrefab) return typeof value['name'] === 'string' ? { kind: 'prefab', prefab: value as unknown as PrefabDef } : null;
  const range = rangeOf(['id'], 'value');
  if (typeof value['id'] !== 'string' || !range) return null;
  const before = content.slice(0, range[0]).split('\n');
  return { kind: 'scene', scene: { name: value['id'], path, line: before.length, column: before.at(-1)!.length + 1 } };
}

/** Whether two readings of a file say the same, so that typing inside a function changes nothing for others. */
function isSame(a: FileSymbols | null, b: FileSymbols | null): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function joinSymbols(files: ReadonlyMap<string, IndexedFile>): ProjectMetadata {
  const scripts: [path: string, symbols: ScriptSymbols][] = [];
  const prefabs = new Map<string, PrefabFile>();
  const uiLayers = new Map<string, UiLayerFile>();
  const scenes: NamedPlace[] = [];
  const dialogueScenes: NamedPlace[] = [];
  for (const [path, { symbols }] of files) {
    if (symbols?.kind === 'script') {
      scripts.push([path, symbols.script]);
      if (symbols.layer) uiLayers.set(symbols.layer.id, { path, layer: symbols.layer });
    } else if (symbols?.kind === 'prefab') prefabs.set(symbols.prefab.name, { path, prefab: symbols.prefab });
    else if (symbols?.kind === 'scene') scenes.push(symbols.scene);
    else if (symbols?.kind === 'dialogue') dialogueScenes.push(...symbols.scenes.map((scene) => ({ ...scene, path })));
  }
  const vocabulary = linkVocabulary(scripts);
  const scriptByPath = new Map(scripts);
  const placesOf = (key: 'procedures' | 'components' | 'openedScenes'): NamedPlace[] =>
    scripts.flatMap(([path, symbols]) => symbols[key].map((place) => ({ ...place, path })));
  return {
    vocabulary: { ...vocabulary, prefabs: [...vocabulary.prefabs, ...Array.from(prefabs, ([name, { path }]) => ({ name, file: path }))] },
    prefabs,
    uiLayers,
    procedures: placesOf('procedures'),
    textTags: scripts.flatMap(([path, { textTags }]) => textTags.map((tag) => ({ ...tag, path }))),
    components: placesOf('components'),
    uiComponents: scripts.flatMap(([path, symbols]) =>
      symbols.uiComponents.map((component) => ({ ...component, path, fields: linkFields(path, component.fields, scriptByPath) })),
    ),
    scenes,
    openedScenes: placesOf('openedScenes'),
    dialogueScenes,
  };
}

export class ProjectIndex {
  private files = new Map<string, IndexedFile>();
  private joined: ProjectMetadata = joinSymbols(this.files);
  private readonly readFile: typeof readFileSymbols;

  /** `readFile` can keep what `readFileSymbols` returned for the next run. */
  constructor(readFile = readFileSymbols) {
    this.readFile = readFile;
  }

  /** What the files of the last `update` define. */
  get metadata(): ProjectMetadata {
    return this.joined;
  }

  /** Takes over the files as they are now. A file whose text is not complete keeps what it defined before. */
  update(files: Files): void {
    const next = new Map<string, IndexedFile>();
    let isChanged = false;
    for (const { path, content } of Object.values(files)) {
      if (!isGameFile(path)) continue;
      const known = this.files.get(path);
      if (known?.content === content) {
        next.set(path, known);
        continue;
      }
      const before = known?.symbols ?? null;
      const now = this.readFile(path, content);
      const isUnchanged = now === undefined || isSame(before, now);
      next.set(path, { content, symbols: isUnchanged ? before : now });
      isChanged ||= !isUnchanged;
    }
    for (const [path, { symbols }] of this.files) isChanged ||= symbols !== null && !next.has(path);
    this.files = next;
    if (isChanged) this.joined = joinSymbols(next);
  }
}

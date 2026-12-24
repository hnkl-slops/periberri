/**
 * Edits the UI layers that a project keeps in `.ui.tsx` files. The text of the file is what is edited, so the code around
 * a part stays. Each edit goes into the undo history of the open scene, together with what it changes in the scene.
 */

import {
  createUiLayerFile,
  duplicateUiPart as copyPartText,
  eachUiPart,
  findUiPart,
  insertUiPart,
  isUiContainer,
  moveUiPart,
  readUiLayer,
  removeUiPart,
  setUiPartValues as setPartValues,
  slugifyProjectName,
  UI_FOLDER,
  UI_LAYER_FILE_SUFFIX,
  UI_PART_TYPES,
  type NewUiPart,
  type UiPart,
  type UiPartPath,
  type UiPartType,
  type UiPartValues,
  type UiSource,
} from '@periberri/builder';
import type { ProjectMetadata, UiComponent, UiLayerFile } from '@periberri/builder/projectIndex';
import type { VocabularyTable } from '@periberri/builder/sceneVocabulary';
import { getProjectMetadata } from '../feats/symbol-indexing/index.ts';
import { translateStatic } from '../locales/index.ts';
import { commitSceneEdit, UI_LAYER_PREFIX, UI_PART_PREFIX, uiLayerId } from './sceneEditing.ts';
import { appendLog, type PickedElement, type StudioState } from './studioStore.ts';

/** The ID of a part in the scene tree, such as `part:Vitals:0.2`. */
export function uiPartTreeId(layer: string, path: UiPartPath): string {
  return `${UI_PART_PREFIX}${layer}:${path.join('.')}`;
}

export function parseUiPartTreeId(treeId: string): { layer: string; path: UiPartPath } | null {
  if (!treeId.startsWith(UI_PART_PREFIX)) return null;
  const [layer, places] = treeId.slice(UI_PART_PREFIX.length).split(':') as [string, string];
  return { layer, path: places === '' ? [] : places.split('.').map(Number) };
}

const parentOf = (path: UiPartPath): UiPartPath => path.slice(0, -1);
const placeOf = (path: UiPartPath): number => path.at(-1)!;

/** Whether the part can be moved, copied and taken away. The code decides about the root and what is in an expression. */
export const isPlainPart = (part: UiPart, path: UiPartPath): boolean => path.length > 0 && part.made === undefined;

function getLayer(state: StudioState, layer: string): UiLayerFile | undefined {
  return getProjectMetadata(state).uiLayers.get(layer);
}

/** Every `id` that a part of a file has. The theme and the tests find parts by it, so new ones are different. */
function listPartIds(state: StudioState): Set<string> {
  const ids = new Set<string>();
  for (const { layer } of getProjectMetadata(state).uiLayers.values()) {
    eachUiPart(layer, ({ id }) => {
      if (id !== undefined) ids.add(id);
    });
  }
  return ids;
}

function takeId(taken: Set<string>, base: string): string {
  let id = base;
  for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
  taken.add(id);
  return id;
}

const slugOf = (layer: string): string => slugifyProjectName(layer.replace(/(?<=[a-z0-9])(?=[A-Z])/g, '-'));

/** What a new part starts with, so that it can be seen and chosen in the preview. */
const NEW_PARTS: Readonly<Record<UiPartType, UiPartValues>> = {
  Box: { style: { width: 120, height: 80, backgroundColor: '#1e293b', borderRadius: 8 } },
  Row: { style: { gap: 8 } },
  Col: { style: { gap: 8 } },
  ScrollView: { style: { width: 200, height: 160, gap: 8 } },
  NineSlice: { texture: '', slices: [16, 16, 16, 16], style: { width: 160, height: 80 } },
  Text: { text: 'Text' },
  Button: { text: 'Button' },
  Sprite: { texture: '', style: { width: 64, height: 64 } },
  Meter: { value: 0.5 },
  Spacer: {},
};

/**
 * Changes the text of the file of `layer` in one undo step. Returns whether it did. A file that does not parse, as while
 * it is being typed, stays as it is, and so does one that the change cannot be made in.
 */
function editLayer(state: StudioState, layer: string, label: string, change: (text: string) => string, joinKey: string | null = null): boolean {
  const file = getLayer(state, layer);
  if (!file) return false;
  const before = state.project.files[file.path]!.content;
  if (!readUiLayer(before)) {
    appendLog(state, 'Studio', 'error', `${file.path} cannot be read now. Fix it before changing the layer.`);
    return false;
  }
  try {
    commitSceneEdit(state, label, () => {}, joinKey, { [file.path]: change(before) });
    return true;
  } catch (error) {
    appendLog(state, 'Studio', 'error', `The change was not made in ${file.path}. ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/** Why no layer can be called `name`, or `null`. */
export function refuseUiLayerName(state: StudioState, name: string): string | null {
  if (!/^\p{Lu}[\p{L}\p{N}_]*$/u.test(name)) return translateStatic('uiLayerRefusal.badName');
  const taken = [...UI_PART_TYPES, ...getProjectMetadata(state).components.map((component) => component.name), ...listUiLayers(state, getProjectMetadata(state))];
  return taken.includes(name) ? translateStatic('uiLayerRefusal.nameTaken', { name }) : null;
}

/** Makes a file for a new layer, and lists the layer in the open scene. Its `name` is one that is not refused. */
export function createUiLayer(state: StudioState, name: string): void {
  const slug = slugOf(name);
  let path = `${UI_FOLDER}/${slug}${UI_LAYER_FILE_SUFFIX}`;
  for (let n = 2; path in state.project.files; n += 1) path = `${UI_FOLDER}/${slug}-${n}${UI_LAYER_FILE_SUFFIX}`;
  commitSceneEdit(
    state,
    translateStatic('sceneStep.createUiLayer', { name }),
    (scene) => {
      scene.ui = [...(scene.ui ?? []), name];
    },
    null,
    { [path]: createUiLayerFile(name, takeId(listPartIds(state), slug)) },
  );
  state.selectedTreeIds = [uiPartTreeId(name, [])];
}

/** Lists a layer that the project has in the open scene. */
export function addUiLayer(state: StudioState, id: string): void {
  commitSceneEdit(state, translateStatic('sceneStep.addUiLayer', { name: id }), (scene) => {
    scene.ui = [...(scene.ui ?? []), id];
  });
  state.selectedTreeIds = [`${UI_LAYER_PREFIX}${id}`];
}

/** Takes a layer out of the open scene. Its file stays, because other scenes may use it. */
export function removeUiLayer(state: StudioState, id: string): void {
  commitSceneEdit(state, translateStatic('sceneStep.removeUiLayer', { name: id }), (scene) => {
    scene.ui = scene.ui?.filter((layer) => uiLayerId(layer) !== id);
    if (scene.ui?.length === 0) delete scene.ui;
  });
  state.selectedTreeIds = ['scene-root'];
}

/** The component of the project called `name`, or nothing when two files export one. */
export function findUiComponent({ uiComponents }: Pick<ProjectMetadata, 'uiComponents'>, name: string | undefined): UiComponent | undefined {
  const found = uiComponents.filter((component) => component.name === name);
  return found.length === 1 ? found[0] : undefined;
}

/** Whether other parts go into `part`. */
function holdsParts(metadata: ProjectMetadata, part: UiPart): boolean {
  return isUiContainer(part) || part.children !== undefined || findUiComponent(metadata, part.component)?.takesChildren === true;
}

/** Where a new part goes when the one at `path` is selected: into a container, and otherwise after the part. */
function findInsertPlace(metadata: ProjectMetadata, { layer }: UiLayerFile, path: UiPartPath): { parent: UiPartPath; index: number } | null {
  const part = findUiPart(layer, path);
  if (!part) return null;
  if (holdsParts(metadata, part)) return { parent: path, index: part.children?.length ?? 0 };
  return path.length === 0 ? null : { parent: parentOf(path), index: placeOf(path) + 1 };
}

export function canAddUiPart(metadata: ProjectMetadata, file: UiLayerFile, path: UiPartPath): boolean {
  return findInsertPlace(metadata, file, path) !== null;
}

/** Every layer that a scene can list: the exported components, and those that the running game has told. */
export function listUiLayers({ project, previewUi }: Pick<StudioState, 'project' | 'previewUi'>, { uiComponents }: Pick<ProjectMetadata, 'uiComponents'>): string[] {
  const inScene = project.scene?.definition.ui?.map(uiLayerId) ?? [];
  return [...new Set([...inScene, ...previewUi.layers.map(({ id }) => id), ...uiComponents.map(({ name }) => name)])].sort();
}

/** The components that can be put into `layer` without the two containing each other. */
export function listComponentsToEmbed({ uiComponents, uiLayers }: Pick<ProjectMetadata, 'uiComponents' | 'uiLayers'>, layer: string): string[] {
  const holdsLayer = (name: string, above: readonly string[] = []): boolean => {
    if (name === layer) return true;
    const file = uiLayers.get(name);
    if (!file || above.includes(name)) return false;
    let isHolding = false;
    eachUiPart(file.layer, ({ component }) => {
      isHolding ||= component !== undefined && holdsLayer(component, [...above, name]);
    });
    return isHolding;
  };
  return [...new Set(uiComponents.map(({ name }) => name))].filter((name) => findUiComponent({ uiComponents }, name) && !holdsLayer(name)).sort();
}

/** What the file at `from` calls the module at `to` in an import. */
function importPath(from: string, to: string): string {
  const [here, there] = [from.split('/').slice(0, -1), to.split('/')];
  const shared = there.findIndex((part, index) => part !== here[index]);
  const up = here.length - shared;
  return `${up === 0 ? './' : '../'.repeat(up)}${there.slice(shared).join('/')}`;
}

/** The `field` of a resource for a value of the file at `path`. `null` for a resource that no variable holds. */
export function uiSourceOf(path: string, { identifier, place }: Pick<VocabularyTable, 'identifier' | 'place'>, field: string): UiSource | null {
  return identifier !== undefined && place ? { identifier, from: importPath(path, place.path), field } : null;
}

function insertAt(state: StudioState, layer: string, label: string, parent: UiPartPath, index: number, id: string | undefined, change: (text: string) => string): void {
  if (editLayer(state, layer, label, change)) {
    state.selectedTreeIds = [uiPartTreeId(layer, [...parent, index])];
    state.elementToFind = id ?? null;
  }
}

/** Adds a part of `type`, or the component called `component`, into the part at `path` or after it. */
export function addUiPart(state: StudioState, layer: string, path: UiPartPath, kind: { type: UiPartType } | { component: string }): void {
  const file = getLayer(state, layer);
  const metadata = getProjectMetadata(state);
  const place = file && findInsertPlace(metadata, file, path);
  if (!place) return;
  const name = 'type' in kind ? kind.type : kind.component;
  const definition = 'component' in kind ? findUiComponent(metadata, kind.component) : undefined;
  if ('component' in kind && !definition) return;
  const id = definition?.takesId === false ? undefined : takeId(listPartIds(state), `${slugOf(layer)}-${slugOf(name)}`);
  const part: NewUiPart = definition
    ? {
        component: name,
        ...(definition.path !== file.path && { from: importPath(file.path, definition.path) }),
        id,
        props: Object.fromEntries(definition.fields.filter(({ key }) => definition.required.includes(key)).map(({ key, defaultValue }) => [key, defaultValue])),
      }
    : { type: (kind as { type: UiPartType }).type, id, ...NEW_PARTS[(kind as { type: UiPartType }).type] };
  insertAt(state, layer, translateStatic('sceneStep.addUiPart', { name }), place.parent, place.index, id, (text) => insertUiPart(text, place.parent, place.index, part));
}

export function deleteUiPart(state: StudioState, layer: string, path: UiPartPath): void {
  if (editLayer(state, layer, translateStatic('sceneStep.deleteUiPart'), (text) => removeUiPart(text, path))) {
    state.selectedTreeIds = [uiPartTreeId(layer, parentOf(path))];
  }
}

/** Copies the part with everything in it, right after it. The copies get ids of their own. */
export function duplicateUiPart(state: StudioState, layer: string, path: UiPartPath): void {
  const file = getLayer(state, layer);
  const part = file && findUiPart(file.layer, path);
  if (!part) return;
  const taken = listPartIds(state);
  const renameId = (id: string): string => takeId(taken, id.replace(/-\d+$/, ''));
  insertAt(state, layer, translateStatic('sceneStep.duplicateUiPart'), parentOf(path), placeOf(path) + 1, undefined, (text) => copyPartText(text, path, renameId));
}

export type UiDropPlace = 'before' | 'inside' | 'after';

/** Where the part at `path` would go when it is dropped on the one at `target`, or `null` where it cannot. */
function findDrop(metadata: ProjectMetadata, { layer }: UiLayerFile, path: UiPartPath, target: UiPartPath, place: UiDropPlace): { parent: UiPartPath; index: number } | null {
  const isWithin = path.every((step, index) => target[index] === step);
  const [moved, part] = [findUiPart(layer, path), findUiPart(layer, target)];
  if (!moved || !isPlainPart(moved, path) || isWithin || !part) return null;
  if (place === 'inside') return holdsParts(metadata, part) ? { parent: target, index: part.children?.length ?? 0 } : null;
  return target.length === 0 ? null : { parent: parentOf(target), index: placeOf(target) + (place === 'after' ? 1 : 0) };
}

/** Moves a part before, after or into another part of the same layer. Does nothing where it cannot go. */
export function dropUiPart(state: StudioState, layer: string, path: UiPartPath, target: UiPartPath, place: UiDropPlace): void {
  const file = getLayer(state, layer);
  const drop = file && findDrop(getProjectMetadata(state), file, path, target, place);
  if (!drop) return;
  let moved = path;
  const isMoved = editLayer(state, layer, translateStatic('sceneStep.moveUiPart'), (text) => {
    const result = moveUiPart(text, path, drop.parent, drop.index);
    moved = result.path;
    return result.text;
  });
  if (isMoved) state.selectedTreeIds = [uiPartTreeId(layer, moved)];
}

export function canDropUiPart(state: StudioState, layer: string, path: UiPartPath, target: UiPartPath, place: UiDropPlace): boolean {
  const file = getLayer(state, layer);
  return file !== undefined && findDrop(getProjectMetadata(state), file, path, target, place) !== null;
}

/** Moves a part one place up or down among its siblings. */
export function shiftUiPart(state: StudioState, layer: string, path: UiPartPath, step: -1 | 1): void {
  if (path.length === 0) return;
  dropUiPart(state, layer, path, [...parentOf(path), placeOf(path) + step], step < 0 ? 'before' : 'after');
}

/** Sets values of a part at once, each by the keys that lead to it, such as `['style', 'gap']`. `undefined` removes one. */
export function setUiPart(state: StudioState, layer: string, path: UiPartPath, changes: readonly (readonly [keys: readonly string[], value: unknown])[]): void {
  const [[keys, value]] = changes as [[readonly string[], unknown]];
  if (keys[0] === 'id' && typeof value === 'string' && listPartIds(state).has(value)) {
    appendLog(state, 'Studio', 'error', translateStatic('uiPart.idTaken', { id: value }));
    return;
  }
  editLayer(
    state,
    layer,
    translateStatic('sceneStep.setField', { field: keys.at(-1)! }),
    (text) => setPartValues(text, path, changes),
    changes.length === 1 ? `${uiPartTreeId(layer, path)}:${keys.join('.')}` : null,
  );
}

/** An element as the preview tells it, with every place of the project's code that made it, from the innermost. */
export type FoundElement = Omit<PickedElement, 'location' | 'part'> & {
  readonly locations: readonly { readonly file: string; readonly line: number; readonly column: number }[];
};

/** Finds the part of a `.ui.tsx` file that made an element, or else the code that did. */
export function locateElement({ uiLayers }: Pick<ProjectMetadata, 'uiLayers'>, { locations, ...element }: FoundElement): PickedElement {
  for (const [index, { file, line, column }] of locations.entries()) {
    for (const { path, layer } of uiLayers.values()) {
      if (path !== file) continue;
      let part: PickedElement['part'] = null;
      let id: string | undefined;
      eachUiPart(layer, (candidate, at) => {
        if (candidate.at !== `${line}:${column}`) return;
        part = { layer: layer.id, path: at };
        id = candidate.id;
      });
      // An element that a component names itself can be restyled by that name. The rest of it stands for the component.
      if (part && (index === 0 || element.id === null || element.id === id)) return { ...element, location: null, part };
    }
  }
  return { ...element, location: locations[0] ?? null, part: null };
}

/**
 * Edits the open `.scene.yaml` in the engine's `SceneDefinition` shape.
 * Each edit is written to the scene's LoroDoc as one `user` change, and the screen reads the scene back from there.
 * Entities are found by their `id`. The engine links a child to its parent by name, so renaming an entity also
 * rewrites the `parent` of its children.
 */

import { DEFAULT_ENTRY_SCENE, SCENE_FILE_SUFFIX } from '@periberri/builder';
import type { SceneEntityDef, SceneUiLayerDef } from '@periberri/core';
import type { LoroDoc, UndoManager } from 'loro-crdt';
import type { SceneVocabulary } from '@periberri/builder/sceneVocabulary';
import { getProjectMetadata } from '../feats/symbol-indexing/index.ts';
import { createEmptyScene, createEntityId, sceneFingerprint } from '../data/studioProject.ts';
import type { EditableScene, EditableSceneEntity, StudioSceneFile } from '../types/project.ts';
import { commitUiFiles, createSceneUndo, readScene, readUiFiles, writeScene, writeUiFiles } from './sceneDocument.ts';
import { addProjectTextFile, forgetTextFiles } from './projectFiles.ts';
import { appendLog, clearDirty, markDirty, updateTextFile, type StudioState } from './studioStore.ts';
import { translateStatic } from '../locales/index.ts';

export type SceneRecordKind = 'components' | 'behaviors';
export type TransformKey = 'x' | 'y' | 'z' | 'rx' | 'ry' | 'rz' | 'sx' | 'sy' | 'sz';
export type SceneFieldValue = number | boolean | string;

/** Adds an empty scene file at the path `periberri.yaml` names, or a default path. */
export function createSceneDocument(state: StudioState): StudioSceneFile {
  const { entryScene } = state.project.manifest;
  const path = entryScene.endsWith(SCENE_FILE_SUFFIX) ? entryScene : DEFAULT_ENTRY_SCENE;
  state.project.scene = createEmptyScene(path);
  state.selectedTreeIds = ['scene-root'];
  markDirty(state, path);
  return state.project.scene;
}

/** What an undo step remembers: what the edit was called, and what was selected when it was made. */
interface SceneStep {
  label: string;
  selection: string[];
}

/**
 * How long after an edit another edit of the same value still joins its undo step. A drag on a number commits on
 * every frame, and this makes the whole drag one step.
 */
const JOIN_WINDOW_MS = 1000;

const undoManagers = new WeakMap<LoroDoc, UndoManager>();
/** What the last edit changed, when it may be joined by the next. `null` after undo, redo and other edits. */
let lastJoinKey: string | null = null;
/**
 * The step being recorded. Loro records a step while it commits, so the edit or undo that is about to commit leaves
 * its description here first.
 */
let stepInFlight: SceneStep = { label: '', selection: ['scene-root'] };

/** The undo history of the open scene. It records from its first use on, which is before the first edit. */
function sceneUndoManager(scene: StudioSceneFile): UndoManager {
  let manager = undoManagers.get(scene.doc);
  if (!manager) {
    manager = createSceneUndo(scene.doc, () => ({ ...stepInFlight }));
    undoManagers.set(scene.doc, manager);
  }
  return manager;
}

function topStep(manager: UndoManager, side: 'undo' | 'redo'): SceneStep | null {
  if (!(side === 'undo' ? manager.canUndo() : manager.canRedo())) return null;
  const value = (side === 'undo' ? manager.topUndoValue() : manager.topRedoValue()) as SceneStep | undefined;
  return value ?? null;
}

function showStepsOf(state: StudioState, scene: StudioSceneFile): void {
  const manager = sceneUndoManager(scene);
  state.sceneHistory = {
    undo: topStep(manager, 'undo')?.label ?? null,
    redo: topStep(manager, 'redo')?.label ?? null,
  };
}

/** Shows what can be undone in the scene that was just opened. Its next edit joins no step of another scene. */
export function showSceneHistory(state: StudioState): void {
  lastJoinKey = null;
  if (state.project.scene) showStepsOf(state, state.project.scene);
}

/** Shows the new definition, and marks the file unsaved unless undo has brought back what is on disk. */
function afterSceneChange(state: StudioState, scene: StudioSceneFile): void {
  scene.definition = readScene(scene.doc);
  showStepsOf(state, scene);
  if (sceneFingerprint(scene.definition) !== scene.savedFingerprint) {
    markDirty(state, scene.path);
    return;
  }
  clearDirty(state, [scene.path]);
}

/**
 * Undoes or redoes the user's last scene edit. It selects what was selected when the edit was made, so the user
 * sees where the change happens. Edits by agents, scripts and other programs are left alone.
 */
function stepSceneHistory(state: StudioState, side: 'undo' | 'redo'): boolean {
  const { scene } = state.project;
  if (!scene) return false;
  const manager = sceneUndoManager(scene);
  const step = topStep(manager, side);
  if (!step) return false;
  state.activeMode = 'workspace';
  // The opposite stack records this step under the same name and place.
  stepInFlight = step;
  lastJoinKey = null;
  noteUiFiles(state, scene, Object.keys(readUiFiles(scene.doc)));
  const uiFiles = readUiFiles(scene.doc);
  if (side === 'undo') manager.undo();
  else manager.redo();
  showUiFiles(state, uiFiles, readUiFiles(scene.doc));
  afterSceneChange(state, scene);
  selectPresentRows(state, scene, step.selection);
  return true;
}

/** Selects those of `rows` that the scene tree still has. */
function selectPresentRows(state: StudioState, { definition }: StudioSceneFile, rows: readonly string[]): void {
  const present = rows.filter(
    (id) => id === 'group-ui' || id.startsWith(UI_LAYER_PREFIX) || id.startsWith(UI_PART_PREFIX) || definition.entities.some((e) => e.id === id),
  );
  const next = present.length > 0 ? present : ['scene-root'];
  // The game may still report the element of the row that was selected, which would select it again.
  if (next.at(-1) !== state.selectedTreeIds.at(-1)) {
    state.pickedElement = null;
    state.elementToFind = null;
  }
  state.selectedTreeIds = next;
}

/**
 * Replaces the whole open scene with `definition`, written as one change from `origin` named `label`. The user's
 * undo history skips it, so ⌘Z never takes back what came from outside the editor.
 */
export function replaceSceneFrom(
  state: StudioState,
  definition: EditableScene,
  origin: 'external' | 'load',
  label: string,
): void {
  const { scene } = state.project;
  if (!scene) return;
  sceneUndoManager(scene);
  lastJoinKey = null;
  writeScene(scene.doc, definition, { v: 1, origin, label });
  afterSceneChange(state, scene);
  selectPresentRows(state, scene, state.selectedTreeIds);
}

export function undoSceneEdit(state: StudioState): boolean {
  return stepSceneHistory(state, 'undo');
}

export function redoSceneEdit(state: StudioState): boolean {
  return stepSceneHistory(state, 'redo');
}

function findEntity(state: StudioState, id: string): EditableSceneEntity | undefined {
  return state.project.scene?.definition.entities.find((e) => e.id === id);
}

/** Tells the history the texts that the files at `paths` have now, which may have been edited as text meanwhile. */
function noteUiFiles({ project }: StudioState, { doc }: StudioSceneFile, paths: readonly string[]): void {
  const texts = Object.fromEntries(paths.flatMap((path) => (project.files[path] ? [[path, project.files[path].content]] : [])));
  commitUiFiles(doc, texts, { v: 1, origin: 'external', label: 'Edited as text' });
}

/** Gives the files the texts that the history has `after` a step. */
function showUiFiles(state: StudioState, before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): void {
  const { files, disk } = state.project;
  for (const path of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const text = after[path];
    if (text === before[path]) continue;
    if (text === undefined) {
      // A file that was saved already stays, and the scene no longer lists its layer.
      if (!disk.texts.has(path)) forgetTextFiles(state, [path]);
      continue;
    }
    if (files[path]) updateTextFile(state, path, text);
    // A file that was renamed or deleted since does not come back.
    else if (before[path] === undefined) addProjectTextFile(state, path, text);
    if (disk.texts.get(path) === text) clearDirty(state, [path]);
  }
}

/**
 * Runs `edit` on a copy of the scene, writes the result to the LoroDoc as one `user` change named `label`, and
 * marks the scene file unsaved. Edits with the same `joinKey` that follow each other join one undo step. `uiFiles` are
 * the new texts of `.ui.tsx` files that the edit changes with the scene.
 */
export function commitSceneEdit(
  state: StudioState,
  label: string,
  edit: (scene: EditableScene) => void,
  joinKey: string | null = null,
  uiFiles: Readonly<Record<string, string>> = {},
): void {
  const { scene } = state.project;
  if (!scene) return;
  const manager = sceneUndoManager(scene);
  noteUiFiles(state, scene, Object.keys(uiFiles));
  const uiFilesBefore = readUiFiles(scene.doc);
  const next = readScene(scene.doc);
  edit(next);
  stepInFlight = { label, selection: [...state.selectedTreeIds] };
  manager.setMergeInterval(joinKey !== null && joinKey === lastJoinKey ? JOIN_WINDOW_MS : 0);
  lastJoinKey = joinKey;
  writeUiFiles(scene.doc, uiFiles);
  writeScene(scene.doc, next, { v: 1, origin: 'user', label });
  showUiFiles(state, uiFilesBefore, readUiFiles(scene.doc));
  afterSceneChange(state, scene);
}

/** Runs `edit` on the entity as one change named `label`. Does nothing when the entity is gone. */
function editEntity(
  state: StudioState,
  id: string,
  label: string,
  edit: (entity: EditableSceneEntity, scene: EditableScene) => void,
  joinKey: string | null = null,
): void {
  if (!findEntity(state, id)) return;
  commitSceneEdit(state, label, (scene) => edit(scene.entities.find((e) => e.id === id)!, scene), joinKey);
}

type ParentLink = Pick<EditableSceneEntity, 'name' | 'parent'>;

/** Whether following `parent` names up from `start` comes back to it. The engine cannot mount such a scene. */
function leadsBackTo(entities: readonly ParentLink[], start: ParentLink): boolean {
  const byName = new Map(entities.flatMap((e) => (e.name === undefined ? [] : [[e.name, e] as const])));
  const seen = new Set<ParentLink>();
  for (let cursor = start.parent === undefined ? undefined : byName.get(start.parent); cursor; ) {
    if (cursor === start) return true;
    if (seen.has(cursor)) return false;
    seen.add(cursor);
    cursor = cursor.parent === undefined ? undefined : byName.get(cursor.parent);
  }
  return false;
}

function nameTaken(state: StudioState, name: string, exceptId?: string): boolean {
  return state.project.scene?.definition.entities.some((e) => e.name === name && e.id !== exceptId) ?? false;
}

export function addSceneEntity(state: StudioState, parentId: string | null = null): EditableSceneEntity {
  const scene = state.project.scene ?? createSceneDocument(state);
  let n = scene.definition.entities.length + 1;
  while (nameTaken(state, `Entity_${n}`)) n += 1;
  const parent = parentId === null ? undefined : findEntity(state, parentId)?.name;
  const id = createEntityId();
  const name = `Entity_${n}`;
  commitSceneEdit(state, translateStatic('sceneStep.addEntity'), (next) => {
    next.entities.push({ id, name, ...(parent !== undefined ? { parent } : {}) });
  });
  state.selectedTreeIds = [id];
  appendLog(state, 'Studio', 'info', `Added entity "${name}" to the scene.`);
  return findEntity(state, id)!;
}

/**
 * Renames an entity and points its children at the new name.
 * Returns why the name was refused, or `null` when it was applied.
 */
export function renameSceneEntity(state: StudioState, id: string, name: string): string | null {
  const trimmed = name.trim();
  if (trimmed === '') return translateStatic('entityRefusal.emptyName');
  if (trimmed.includes('/')) return translateStatic('entityRefusal.slashInName');
  if (nameTaken(state, trimmed, id)) return translateStatic('entityRefusal.nameTaken', { name: trimmed });
  const entities = state.project.scene?.definition.entities ?? [];
  const previous = findEntity(state, id)?.name;
  const renamed = entities.map((e) => ({
    id: e.id,
    name: e.id === id ? trimmed : e.name,
    parent: previous !== undefined && e.parent === previous ? trimmed : e.parent,
  }));
  if (leadsBackTo(renamed, renamed.find((e) => e.id === id)!)) {
    return translateStatic('entityRefusal.nameMakesLoop', { name: trimmed });
  }
  editEntity(state, id, translateStatic('sceneStep.renameEntity'), (entity, scene) => {
    const previous = entity.name;
    entity.name = trimmed;
    if (previous === undefined) return;
    for (const child of scene.entities) {
      if (child.parent === previous) child.parent = trimmed;
    }
  });
  return null;
}

/** Returns why the parent was refused, or `null` when it was applied. */
export function setSceneEntityParent(state: StudioState, id: string, parentId: string | null): string | null {
  if (parentId === null) {
    editEntity(state, id, translateStatic('sceneStep.moveToRoot'), (entity) => {
      delete entity.parent;
    });
    return null;
  }
  const parent = findEntity(state, parentId);
  if (!parent?.name) return translateStatic('entityRefusal.parentNeedsName');
  const entities = state.project.scene?.definition.entities ?? [];
  const moved = entities.map((e) => (e.id === id ? { ...e, parent: parent.name } : e));
  if (leadsBackTo(moved, moved.find((e) => e.id === id)!)) {
    return translateStatic('entityRefusal.underOwnChild');
  }
  editEntity(state, id, translateStatic('sceneStep.moveEntity'), (entity) => {
    entity.parent = parent.name;
  });
  return null;
}

/** `name` without the ` (2)` that a duplicate's name ends with. */
function withoutCopyNumber(name: string): string {
  return name.replace(/ \(\d+\)$/, '');
}

/** The entities with `ids` and everything under them. */
function collectSubtrees(scene: EditableScene, ids: readonly string[]): Set<EditableSceneEntity> {
  const found = new Set(scene.entities.filter((e) => e.id !== undefined && ids.includes(e.id)));
  // A Set also visits what is added while it is being walked, and takes each entity once even if parents form a loop.
  for (const { name } of found) {
    if (name === undefined) continue;
    for (const e of scene.entities) if (e.parent === name) found.add(e);
  }
  return found;
}

/** `ids` without the entities that sit under another one of them. */
function withoutNested(scene: EditableScene, ids: readonly string[]): string[] {
  const selected = scene.entities.filter((e) => e.id !== undefined && ids.includes(e.id));
  const nested = new Set<EditableSceneEntity>();
  for (const e of selected) {
    if (nested.has(e)) continue;
    for (const under of collectSubtrees(scene, [e.id!])) if (under !== e) nested.add(under);
  }
  return selected.filter((e) => !nested.has(e)).map((e) => e.id!);
}

/** Copies the entity `id` and everything under it into `scene`, right after them. Returns the id of the copy. */
function copySubtree(scene: EditableScene, id: string): string {
  const subtree = [...collectSubtrees(scene, [id])];
  const taken = new Set(scene.entities.flatMap((e) => (e.name === undefined ? [] : [e.name])));
  const renamed = new Map<string, string>();
  const copies = subtree.map((original) => {
    const copy = { ...structuredClone(original), id: createEntityId() };
    if (original.name !== undefined) {
      const base = withoutCopyNumber(original.name);
      let n = 2;
      while (taken.has(`${base} (${n})`)) n += 1;
      copy.name = `${base} (${n})`;
      taken.add(copy.name);
      renamed.set(original.name, copy.name);
    }
    return copy;
  });
  for (const copy of copies.slice(1)) copy.parent = renamed.get(copy.parent!) ?? copy.parent;
  const last = Math.max(...subtree.map((e) => scene.entities.indexOf(e)));
  scene.entities.splice(last + 1, 0, ...copies);
  return copies[0]!.id;
}

/**
 * Copies entities together with everything under them, and selects the copies. Copies get new ids and names that no
 * other entity has, and the children of a copy name the copy as their parent. Returns the copies of `ids`. An entity
 * under another one of `ids` is copied with that one only.
 */
export function duplicateSceneEntities(state: StudioState, ids: readonly string[]): EditableSceneEntity[] {
  const present = ids.filter((id) => findEntity(state, id));
  if (present.length === 0) return [];
  let copyIds: string[] = [];
  commitSceneEdit(state, present.length === 1 ? translateStatic('sceneStep.duplicateEntity') : translateStatic('sceneStep.duplicateEntities'), (scene) => {
    copyIds = withoutNested(scene, present).map((id) => copySubtree(scene, id));
  });
  state.selectedTreeIds = copyIds;
  return copyIds.map((id) => findEntity(state, id)!);
}

/** Removes entities and everything under them. */
export function deleteSceneEntities(state: StudioState, ids: readonly string[]): void {
  const present = ids.filter((id) => findEntity(state, id));
  if (present.length === 0) return;
  let deleted = new Set<EditableSceneEntity>();
  commitSceneEdit(state, present.length === 1 ? translateStatic('sceneStep.deleteEntity') : translateStatic('sceneStep.deleteEntities'), (scene) => {
    deleted = collectSubtrees(scene, present);
    scene.entities = scene.entities.filter((e) => !deleted.has(e));
  });
  const deletedIds = new Set([...deleted].map((e) => e.id));
  const kept = state.selectedTreeIds.filter((id) => !deletedIds.has(id));
  state.selectedTreeIds = kept.length > 0 ? kept : ['scene-root'];
  const [first] = deleted;
  appendLog(
    state,
    'Studio',
    'info',
    deleted.size === 1 ? `Deleted entity "${first!.name ?? first!.id}".` : `Deleted ${deleted.size} entities.`,
  );
}

/** Sets one transform value. `undefined` removes it, so the prefab or the default applies. */
export function setSceneEntityTransform(state: StudioState, id: string, key: TransformKey, value: number | undefined): void {
  editEntity(state, id, translateStatic('sceneStep.setTransform'), (entity) => {
    const transform = { ...entity.transform };
    if (value === undefined) delete transform[key];
    else transform[key] = value;
    if (Object.keys(transform).length > 0) entity.transform = transform;
    else delete entity.transform;
  }, `transform:${id}:${key}`);
}

/** Sets the prefab. An empty name removes it. */
export function setSceneEntityPrefab(state: StudioState, id: string, prefab: string): void {
  editEntity(state, id, translateStatic('sceneStep.setPrefab'), (entity) => {
    if (prefab === '') delete entity.prefab;
    else entity.prefab = prefab;
  });
}

/** Turns entities on or off. The game leaves out what is off, with everything under it. */
export function setSceneEntitiesEnabled(state: StudioState, ids: readonly string[], enabled: boolean): void {
  const step = `${enabled ? 'enable' : 'disable'}${ids.length === 1 ? 'Entity' : 'Entities'}` as const;
  commitSceneEdit(state, translateStatic(`sceneStep.${step}`), (scene) => {
    for (const entity of scene.entities) {
      if (entity.id === undefined || !ids.includes(entity.id)) continue;
      if (enabled) delete entity.enabled;
      else entity.enabled = false;
    }
  });
}

type UiLayerFields = Exclude<NonNullable<EditableScene['ui']>[number], string>;

function editUiLayer(
  state: StudioState,
  layerId: string,
  label: string,
  edit: (layer: UiLayerFields) => void,
  joinKey: string | null = null,
): void {
  commitSceneEdit(state, label, (scene) => {
    scene.ui = scene.ui?.map((layer) => {
      if (uiLayerId(layer) !== layerId) return layer;
      const fields = typeof layer === 'string' ? { id: layer } : layer;
      edit(fields);
      return fields;
    });
  }, joinKey);
}

/** Turns a UI layer on or off. The game leaves out what is off. */
export function setUiLayerEnabled(state: StudioState, layerId: string, enabled: boolean): void {
  editUiLayer(state, layerId, enabled ? translateStatic('sceneStep.enableUiLayer') : translateStatic('sceneStep.disableUiLayer'), (layer) => {
    if (enabled) delete layer.enabled;
    else layer.enabled = false;
  });
}

export function setUiLayerOrder(state: StudioState, layerId: string, zOrder: number): void {
  editUiLayer(state, layerId, translateStatic('sceneStep.setUiLayerOrder'), (layer) => {
    layer.zOrder = zOrder;
  }, `zOrder:${layerId}`);
}

/** Gives a UI layer a value for one of its props. */
export function setUiLayerProp(state: StudioState, layerId: string, name: string, value: SceneFieldValue): void {
  editUiLayer(state, layerId, translateStatic('sceneStep.setUiLayerProp', { name }), (layer) => {
    layer.props = { ...layer.props, [name]: value };
  }, `prop:${layerId}:${name}`);
}

/** Names of the components and behaviors set on an entity itself, not counting those of its prefab. */
export function attachedNames(entity: Pick<SceneEntityDef, 'components' | 'behaviors'>): string[] {
  return [...new Set([...Object.keys(entity.components ?? {}), ...Object.keys(entity.behaviors ?? {})])];
}

/** Names of the behaviors on `entity` that need the component table `tableName`. */
export function behaviorsRequiring(
  entity: SceneEntityDef,
  tableName: string,
  vocabulary: SceneVocabulary,
): string[] {
  return attachedNames(entity).filter(
    (name) => vocabulary.behaviors.find((b) => b.name === name)?.requires.includes(tableName) ?? false,
  );
}

/**
 * Adds a component table or a behavior to an entity. It sets no value, so the defaults in the code apply.
 * A behavior also brings the component tables its `use` names. Returns the names that were added.
 */
export function attachSceneRecord(
  state: StudioState,
  id: string,
  kind: SceneRecordKind,
  name: string,
  vocabulary: SceneVocabulary,
): string[] {
  const added: string[] = [];
  editEntity(state, id, translateStatic('sceneStep.attach', { name }), (entity) => {
    const inherited = getProjectMetadata(state).prefabs.get(entity.prefab ?? '')?.prefab ?? {};
    const present = new Set([...attachedNames(entity), ...attachedNames(inherited)]);
    const attach = (recordKind: SceneRecordKind, recordName: string) => {
      if (present.has(recordName)) return;
      present.add(recordName);
      (entity[recordKind] ??= {})[recordName] = {};
      added.push(recordName);
    };
    if (kind === 'behaviors') {
      const required = vocabulary.behaviors.find((b) => b.name === name)?.requires ?? [];
      for (const table of required) attach('components', table);
    }
    attach(kind, name);
  });
  return added;
}

/** Removes a component table or a behavior. A table that an attached behavior needs is kept, and the result says why. */
export function detachSceneRecord(
  state: StudioState,
  id: string,
  kind: SceneRecordKind,
  name: string,
  vocabulary: SceneVocabulary,
): { removed: boolean; blockedBy: string[] } {
  const entity = findEntity(state, id);
  if (!entity) return { removed: false, blockedBy: [] };
  const blockedBy = kind === 'components' ? behaviorsRequiring(entity, name, vocabulary) : [];
  if (blockedBy.length > 0) return { removed: false, blockedBy };
  editEntity(state, id, translateStatic('sceneStep.detach', { name }), (e) => {
    const records = e[kind];
    if (!records) return;
    delete records[name];
    if (Object.keys(records).length === 0) delete e[kind];
  });
  return { removed: true, blockedBy: [] };
}

/** Sets one value. The record is made when only the prefab has it so far. */
export function setSceneRecordField(
  state: StudioState,
  id: string,
  kind: SceneRecordKind,
  name: string,
  key: string,
  value: SceneFieldValue,
): void {
  editEntity(state, id, translateStatic('sceneStep.setField', { field: `${name}.${key}` }), (entity) => {
    const records = (entity[kind] ??= {});
    (records[name] ??= {})[key] = value;
  }, `field:${id}:${kind}:${name}:${key}`);
}

/** Edits the scene's own fields, such as `id`, `ui` and `onEnter`. */
export function editSceneRoot(state: StudioState, edit: (scene: EditableScene) => void): void {
  commitSceneEdit(state, translateStatic('sceneStep.editSettings'), edit);
}

/** Starts the ID of a UI layer in the scene tree. The rest is its name. */
export const UI_LAYER_PREFIX = 'ui:';

/** Starts the ID of a part in the scene tree. The layer and the places of the part among its siblings follow. */
export const UI_PART_PREFIX = 'part:';

/** The name a UI layer is listed under. A layer is a component name, or an object that carries one in `id`. */
export function uiLayerId(layer: SceneUiLayerDef): string {
  return typeof layer === 'string' ? layer : layer.id;
}

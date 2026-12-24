/**
 * Keeps the open scene in a LoroDoc, so every edit is a change with an origin and a label.
 *
 * The scene's own fields live in the map `scene`. Entities are nodes of the tree `entities`: the tree holds who is
 * under whom, so a rename never breaks a child's link, and two moves at once cannot make a loop. Writing the file
 * turns the tree back into the engine's `SceneDefinition`, where a child names its parent.
 */

import { LoroDoc, LoroMap, UndoManager, type LoroTree, type LoroTreeNode, type Value } from 'loro-crdt';
import type { EditableScene, EditableSceneEntity } from '../types/project.ts';

/** Who made a change. Only `user` changes are undone by ⌘Z. */
export type ChangeOrigin = 'user' | 'load' | `agent:${string}` | `script:${string}` | 'external';

/** What each change carries in its commit message. Other peers read it from there. */
export interface ChangeMessage {
  readonly v: 1;
  readonly origin: ChangeOrigin;
  readonly label: string;
}

const ROOT_KEYS = ['id', 'ui', 'onEnter'] as const;
/** Entity fields kept as plain values on a tree node. */
const SCALAR_KEYS = ['id', 'name', 'socket', 'prefab', 'enabled'] as const;
/** Entity fields kept as maps on a tree node, so two people can change different keys at once. */
const MAP_KEYS = ['transform', 'components', 'behaviors'] as const;
/** Map fields whose key order matters: the engine mounts components and behaviors in the order they are written. */
const ORDERED_KEYS = ['components', 'behaviors'] as const;
/** The order an entity's fields are read back in, so a saved file keeps a steady shape. */
const ENTITY_KEYS = ['id', 'name', 'parent', 'socket', 'prefab', 'enabled', 'transform', 'components', 'behaviors'] as const;
/**
 * A `parent` name that matches no entity cannot be a tree edge. It is kept on the node as written, so saving the
 * file does not lose it.
 */
const UNRESOLVED_PARENT = 'unresolvedParent';

type JsonRecord = Record<string, unknown>;

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function setOrDelete(map: LoroMap, key: string, value: unknown): void {
  if (sameJson(map.get(key), value)) return;
  if (value === undefined) map.delete(key);
  else map.set(key, value as never);
}

/**
 * Gets the map under `key`, making it when it is missing. Two peers that make it at once get the same map, so both
 * of their keys survive the merge.
 */
function childMap(map: LoroMap, key: string): LoroMap {
  const existing = map.get(key);
  if (existing instanceof LoroMap) return existing;
  if (existing !== undefined) map.delete(key);
  return map.ensureMergeableMap(key);
}

/** Writes `next` into `map` key by key. Nested objects become nested maps. Keys missing from `next` are removed. */
function writeRecord(map: LoroMap, next: JsonRecord | undefined, depth: number): void {
  const wanted = next ?? {};
  for (const key of map.keys()) {
    if (!(key in wanted)) map.delete(key);
  }
  for (const [key, value] of Object.entries(wanted)) {
    const nested = depth > 0 && typeof value === 'object' && value !== null && !Array.isArray(value);
    if (nested) writeRecord(childMap(map, key), value as JsonRecord, depth - 1);
    else setOrDelete(map, key, value);
  }
}

function nodeEntityId(node: LoroTreeNode): string | undefined {
  const id = node.data.get('id');
  return typeof id === 'string' ? id : undefined;
}

function liveNodes(tree: LoroTree): LoroTreeNode[] {
  return tree.nodes().filter((node) => !node.isDeleted());
}

/** Where `key`'s record order is kept on a node. A LoroMap does not keep the order its keys were set in. */
function orderKey(key: string): string {
  return `${key}Order`;
}

/**
 * Finds each entity's parent by name. An edge that would close a loop, such as an entity under its own child, is
 * left unresolved, so the tree stays a tree and the name is still saved as written.
 */
function resolveParents(entities: readonly EditableSceneEntity[]): Map<string, string | undefined> {
  const idByName = new Map(entities.flatMap((e) => (e.name === undefined ? [] : [[e.name, e.id!] as const])));
  const parentById = new Map(entities.map((e) => [e.id!, e.parent === undefined ? undefined : idByName.get(e.parent)]));
  for (const entity of entities) {
    for (let cursor = parentById.get(entity.id!); cursor !== undefined; cursor = parentById.get(cursor)) {
      if (cursor !== entity.id) continue;
      parentById.set(entity.id!, undefined);
      break;
    }
  }
  return parentById;
}

function depthOf(id: string, parentById: ReadonlyMap<string, string | undefined>): number {
  let depth = 0;
  for (let cursor = parentById.get(id); cursor !== undefined; cursor = parentById.get(cursor)) depth += 1;
  return depth;
}

function writeEntityFields(node: LoroTreeNode, entity: EditableSceneEntity, unresolvedParent: string | undefined): void {
  for (const key of SCALAR_KEYS) setOrDelete(node.data, key, entity[key]);
  setOrDelete(node.data, UNRESOLVED_PARENT, unresolvedParent);
  // `components` and `behaviors` hold one map per record, so their depth is one more than `transform`'s.
  for (const key of MAP_KEYS) {
    const value = entity[key] as JsonRecord | undefined;
    if (value === undefined) {
      if (node.data.get(key) !== undefined) node.data.delete(key);
      continue;
    }
    writeRecord(childMap(node.data, key), value, key === 'transform' ? 0 : 1);
  }
  for (const key of ORDERED_KEYS) {
    const records = entity[key];
    setOrDelete(node.data, orderKey(key), records === undefined ? undefined : Object.keys(records));
  }
}

/**
 * Writes the difference between the scene in `doc` and `next` as tree and map operations, then commits it as one
 * change. Nothing is committed when `next` equals what `doc` holds.
 */
export function writeScene(doc: LoroDoc, next: EditableScene, message: ChangeMessage): void {
  if (next.entities.some((e) => e.id === undefined)) throw new Error('Every entity needs an id before it is written.');
  const root = doc.getMap('scene');
  for (const key of ROOT_KEYS) setOrDelete(root, key, next[key]);

  const tree = doc.getTree('entities');
  const nodeById = new Map<string, LoroTreeNode>();
  for (const node of liveNodes(tree)) {
    const id = nodeEntityId(node);
    if (id !== undefined) nodeById.set(id, node);
  }
  for (const entity of next.entities) {
    if (!nodeById.has(entity.id!)) nodeById.set(entity.id!, tree.createNode());
  }

  const parentById = resolveParents(next.entities);
  // A node cannot go under its own descendant. Every node that changes parent first goes to the top, then they go to
  // their new parents shallowest first. By then each new parent hangs where it will stay, outside the moved node.
  const parentNodeOf = (id: string) => {
    const parentId = parentById.get(id);
    return parentId === undefined ? undefined : nodeById.get(parentId);
  };
  const moving = next.entities.filter((e) => nodeById.get(e.id!)!.parent()?.id !== parentNodeOf(e.id!)?.id);
  for (const entity of moving) tree.move(nodeById.get(entity.id!)!.id, undefined);
  moving.sort((a, b) => depthOf(a.id!, parentById) - depthOf(b.id!, parentById));
  for (const entity of moving) {
    const parentNode = parentNodeOf(entity.id!);
    if (parentNode !== undefined) tree.move(nodeById.get(entity.id!)!.id, parentNode.id);
  }

  // Siblings keep the order they have in `next`, which is the order the engine creates them in.
  const previousSibling = new Map<string | undefined, LoroTreeNode>();
  for (const entity of next.entities) {
    const node = nodeById.get(entity.id!)!;
    const parentId = parentById.get(entity.id!);
    const before = previousSibling.get(parentId);
    const expectedIndex = before === undefined ? 0 : before.index()! + 1;
    if (node.index() !== expectedIndex) {
      if (before === undefined) node.moveBefore(node.parent()?.children()?.[0] ?? tree.roots()[0]!);
      else node.moveAfter(before);
    }
    previousSibling.set(parentId, node);
    writeEntityFields(node, entity, parentId === undefined ? entity.parent : undefined);
  }

  // Deletes come after the moves: deleting a node takes everything still under it.
  const kept = new Set(next.entities.map((e) => e.id));
  for (const [id, node] of nodeById) {
    if (!kept.has(id) && !node.isDeleted()) tree.delete(node.id);
  }

  doc.commit({ origin: message.origin, message: JSON.stringify(message) });
}

/**
 * The texts of the `.ui.tsx` files that were edited with the scene, by path. An edit can change the scene and such a
 * file at once, and undo takes back both.
 */
const UI_FILES = 'uiFiles';

/** Puts `texts` into `doc`. They become a part of the next change, or one of their own with `commitUiFiles`. */
export function writeUiFiles(doc: LoroDoc, texts: Readonly<Record<string, string>>): void {
  const map = doc.getMap(UI_FILES);
  for (const [path, text] of Object.entries(texts)) setOrDelete(map, path, text);
}

export function commitUiFiles(doc: LoroDoc, texts: Readonly<Record<string, string>>, message: ChangeMessage): void {
  writeUiFiles(doc, texts);
  doc.commit({ origin: message.origin, message: JSON.stringify(message) });
}

export function readUiFiles(doc: LoroDoc): Record<string, string> {
  return doc.getMap(UI_FILES).toJSON() as Record<string, string>;
}

/** Reads the scene in `doc` as the engine writes it. Parents come before their children. */
export function readScene(doc: LoroDoc): EditableScene {
  const root = doc.getMap('scene').toJSON() as JsonRecord;
  const tree = doc.getTree('entities');
  const entities: EditableSceneEntity[] = [];

  const visit = (node: LoroTreeNode, parentName: string | undefined) => {
    const data = node.data.toJSON() as JsonRecord;
    const unresolved = data[UNRESOLVED_PARENT];
    data['parent'] = parentName ?? (typeof unresolved === 'string' ? unresolved : undefined);
    for (const key of ORDERED_KEYS) {
      const records = data[key] as JsonRecord | undefined;
      const order = data[orderKey(key)];
      if (records === undefined || !Array.isArray(order)) continue;
      // Keys missing from the order, as after two people add records at once, go last.
      const keys = [...new Set([...order.filter((k): k is string => typeof k === 'string' && k in records), ...Object.keys(records)])];
      data[key] = Object.fromEntries(keys.map((k) => [k, records[k]]));
    }
    const entity = Object.fromEntries(
      ENTITY_KEYS.flatMap((key) => (data[key] === undefined ? [] : [[key, data[key]]])),
    ) as EditableSceneEntity;
    entities.push(entity);
    for (const child of node.children() ?? []) visit(child, entity.name);
  };
  for (const node of tree.roots()) visit(node, undefined);

  const scene: JsonRecord = {};
  for (const key of ROOT_KEYS) {
    if (root[key] !== undefined) scene[key] = root[key];
  }
  return { ...(scene as Omit<EditableScene, 'entities'>), entities };
}

/** Makes a LoroDoc that holds `definition`, committed as one `load` change named `label`. */
export function createSceneDoc(definition: EditableScene, label: string): LoroDoc {
  const doc = new LoroDoc();
  doc.setRecordTimestamp(true);
  // Loro joins back-to-back commits that carry the same message into one change. Each edit stays its own change, so
  // the history and undo can step through them one by one.
  doc.setChangeMergeInterval(-1);
  writeScene(doc, definition, { v: 1, origin: 'load', label });
  return doc;
}

/** Origins whose changes ⌘Z leaves alone. Only the user's own edits are undone. */
const NOT_UNDONE: readonly ChangeOrigin[] = ['load', 'external', 'agent:', 'script:'];

/**
 * Makes the undo history of one scene. Each step keeps what `describeStep` returns when it is recorded, such as
 * where the user was and what the edit was called, so undo can show that place first.
 */
export function createSceneUndo(doc: LoroDoc, describeStep: () => Value): UndoManager {
  return new UndoManager(doc, {
    // Every edit is its own step. A drag that should be one step is committed once when it ends.
    mergeInterval: 0,
    maxUndoSteps: 200,
    excludeOriginPrefixes: [...NOT_UNDONE],
    onPush: () => ({ value: describeStep(), cursors: [] }),
  });
}

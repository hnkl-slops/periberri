/**
 * Reads and writes the text of `.scene.yaml` files. `decodeScene` of `@periberri/core` checks what the text holds.
 */

import {
  isAlias,
  isCollection,
  isMap,
  isScalar,
  isSeq,
  parse,
  parseDocument,
  stringify,
  visit,
  type Document,
  type Node,
  type Pair,
  type YAMLMap,
  type YAMLSeq,
} from 'yaml';

export const SCENE_FILE_SUFFIX = '.scene.yaml';

/** Long strings stay on one line, and an object used twice is written twice instead of as an anchor and an alias. */
const STRINGIFY_OPTIONS = { lineWidth: 0, aliasDuplicateObjects: false } as const;

/** Maps whose key order has a meaning: the engine mounts components and behaviors in the order they are written. */
const ORDERED_MAPS = new Set(['components', 'behaviors']);

type YamlRecord = Record<string, unknown>;

function isRecord(v: unknown): v is YamlRecord {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Reads the text of a `.scene.yaml`. Throws when it is not YAML. */
export function parseSceneYaml(source: string): unknown {
  return parse(source);
}

/** Writes the text of a new `.scene.yaml`. */
export function createSceneYaml(scene: object): string {
  return stringify(scene, STRINGIFY_OPTIONS);
}

/** Replaces every alias with a copy of what it points at, so that changing one place leaves the others alone. */
function expandAliases(document: Document): void {
  visit(document, {
    Alias: (_key, alias) => alias.resolve(document)?.clone() as Node | undefined,
  });
  visit(document, {
    Node: (_key, node) => {
      if (!isAlias(node)) delete node.anchor;
    },
  });
}

function createNode(document: Document, value: unknown): Node {
  return document.createNode(value, STRINGIFY_OPTIONS) as Node;
}

function keyOf(pair: Pair): string {
  return String(isScalar(pair.key) ? pair.key.value : pair.key);
}

function updateMap(document: Document, map: YAMLMap, value: YamlRecord, ordered: boolean): void {
  const keys = Object.keys(value).filter((key) => value[key] !== undefined);
  map.items = map.items.filter((pair) => keys.includes(keyOf(pair)));
  const pairByKey = new Map(map.items.map((pair) => [keyOf(pair), pair]));
  for (const key of keys) {
    const pair = pairByKey.get(key);
    if (pair) pair.value = updateNode(document, pair.value as Node | null, value[key], ORDERED_MAPS.has(key));
    else map.items.push(document.createPair(key, value[key], STRINGIFY_OPTIONS));
  }
  if (ordered) map.items.sort((a, b) => keys.indexOf(keyOf(a)) - keys.indexOf(keyOf(b)));
}

/**
 * Finds the node each item of `items` was read from: by `id`, else by `name` among nodes without an `id`, else the next
 * one that has neither. Items that are not mappings are found by position. Comments then stay with their entity when others are added, moved or removed.
 */
function updateSeq(document: Document, seq: YAMLSeq, items: readonly unknown[]): void {
  const nodes = seq.items as Node[];
  const nodeByIdentity = new Map<string, Node>();
  const nameless: Node[] = [];
  for (const node of nodes) {
    if (!isMap(node)) continue;
    const id = node.get('id');
    if (id === undefined && node.get('name') === undefined) {
      nameless.push(node);
      continue;
    }
    const identity = id === undefined ? `name:${node.get('name')}` : `id:${id}`;
    if (!nodeByIdentity.has(identity)) nodeByIdentity.set(identity, node);
  }
  const take = (identity: string): Node | undefined => {
    const node = nodeByIdentity.get(identity);
    nodeByIdentity.delete(identity);
    return node;
  };
  seq.items = items.map((item, index) => {
    if (!isRecord(item)) {
      const node = nodes[index];
      return updateNode(document, isMap(node) ? null : (node ?? null), item, false);
    }
    if (item['id'] === undefined && item['name'] === undefined) {
      return updateNode(document, nameless.shift() ?? null, item, false);
    }
    const node = take(`id:${item['id']}`) ?? take(`name:${item['name']}`);
    return updateNode(document, node ?? null, item, false);
  });
}

/** Returns `node` changed to hold `value`, or a new node with the comments of `node` when it cannot. */
function updateNode(document: Document, node: Node | null, value: unknown, ordered: boolean): Node {
  if (isMap(node) && isRecord(value)) {
    updateMap(document, node, value, ordered);
    return node;
  }
  if (isSeq(node) && Array.isArray(value)) {
    updateSeq(document, node, value);
    return node;
  }
  if (isScalar(node) && node.value === value) return node;
  const next = createNode(document, value);
  if (node === null) return next;
  next.commentBefore = node.commentBefore;
  next.spaceBefore = node.spaceBefore;
  // A comment after a value sits on its line, where a collection has no place for it.
  if (!isCollection(next)) next.comment = node.comment;
  return next;
}

/**
 * Changes the text of a `.scene.yaml` to hold `scene`. Comments, and the key order and style of what did not change,
 * stay as written. Anchors and aliases are written out.
 */
export function updateSceneYaml(source: string, scene: object): string {
  const document = parseDocument(source);
  if (!isMap(document.contents)) return createSceneYaml(scene);
  expandAliases(document);
  updateMap(document, document.contents, scene as YamlRecord, false);
  return document.toString({ lineWidth: STRINGIFY_OPTIONS.lineWidth });
}

/** Edits the text of YAML files that people also write by hand. */

import { isMap, isNode, isScalar, isSeq, parse, parseDocument, type Document, type Node } from 'yaml';

export function parseYaml(source: string): unknown {
  return parse(source);
}

/** Removes the mappings around `path` that hold nothing any more. */
function dropEmptyMaps(document: Document, path: readonly string[]): void {
  for (let depth = path.length - 1; depth > 0; depth--) {
    const map = document.getIn(path.slice(0, depth), true);
    if (!isMap(map) || map.items.length > 0) return;
    document.deleteIn(path.slice(0, depth));
  }
}

/**
 * Sets the value at `path` in the text of a YAML mapping, and keeps its comments and every other key. `undefined`
 * removes the value, and the mappings that only held it.
 */
export function setYamlValue(source: string, path: readonly string[], value: unknown): string {
  const document = parseDocument(source);
  if (value === undefined) {
    if (!document.hasIn(path)) return source;
    document.deleteIn(path);
    dropEmptyMaps(document, path);
    return isMap(document.contents) && document.contents.items.length === 0 ? '' : document.toString();
  }
  for (let depth = 0; depth < path.length; depth++) {
    const parent = path.slice(0, depth);
    if (!isMap(document.getIn(parent, true))) document.setIn(parent, document.createNode({}));
  }
  document.setIn(path, value);
  return document.toString();
}

/** The keys and list positions that lead to a value. */
export type YamlPath = readonly (string | number)[];

/** The contents of a YAML file, with the place of each value in its text. */
export interface LocatedYaml {
  /** Where the text is not YAML. `value` is undefined then. */
  readonly errors: readonly { readonly start: number; readonly end: number; readonly message: string }[];
  readonly value: unknown;
  /** The offsets where the value at `path`, or its key in the mapping around it, starts and ends. */
  rangeOf(path: YamlPath, part: 'key' | 'value'): readonly [start: number, end: number] | null;
}

/** Reads a YAML file to point at places in it. */
export function locateYaml(source: string): LocatedYaml {
  const document = parseDocument(source, { prettyErrors: false });
  const childOf = (node: unknown, step: string | number): { key: unknown; value: unknown } | undefined => {
    if (isMap(node)) return node.items.find(({ key }) => String(isScalar(key) ? key.value : key) === String(step));
    if (isSeq(node) && typeof step === 'number') return { key: null, value: node.items[step] };
    return undefined;
  };
  const toRange = (node: unknown): readonly [number, number] | null => {
    const range = isNode(node) ? (node as Node).range : null;
    return range ? [range[0], range[1]] : null;
  };
  return {
    errors: document.errors.map(({ pos: [start, end], message }) => ({ start, end, message })),
    value: document.errors.length > 0 ? undefined : document.toJS(),
    rangeOf(path, part) {
      let found: { key: unknown; value: unknown } | undefined = { key: null, value: document.contents };
      for (const step of path) found = found && childOf(found.value, step);
      return found ? toRange(part === 'key' ? found.key : found.value) : null;
    },
  };
}

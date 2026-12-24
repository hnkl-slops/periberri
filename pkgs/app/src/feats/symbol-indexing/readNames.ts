/** Reads the names that a file writes, for finding what a name in a dialogue script stands for. */

import { PREFAB_FILE_SUFFIX, SCENE_FILE_SUFFIX } from '@periberri/builder';

/** A line that writes a name, and where in it. */
export interface NameLine {
  readonly line: number;
  readonly column: number;
  readonly text: string;
}

/**
 * Everything between two quotes of a kind. An apostrophe in a comment then hides nothing behind it, and neither do
 * quotes of another kind around a string.
 */
const QUOTED = [/(?<=')[^']+(?=')/gu, /(?<=")[^"]+(?=")/gu, /(?<=`)[^`]+(?=`)/gu];
/** A key of an object in code or JSON. */
const KEY = /(?<=(?:^|[{,])\s*)[\p{L}\p{N}_$-]+(?=\s*:)/gu;
/** A value or a key of YAML, which needs no quotes for either. */
const YAML_WORD = /(?<=^\s*|[:,-]\s+|[[{]\s*)(?!-\s)[^\s,:#"'`[\]{}](?:[^,#[\]{}:]|:(?!\s|$)|(?<!\s)#)*?(?=\s*(?:$|[,\]}])|\s+#|:(?:\s|$))/gu;

/** The first place in each line of every name that is a whole string or a key. */
export function readNames(path: string, content: string): Map<string, NameLine[]> {
  const names = new Map<string, NameLine[]>();
  const isYaml = path.endsWith(SCENE_FILE_SUFFIX) || path.endsWith(PREFAB_FILE_SUFFIX);
  if (!isYaml && !/\.(?:tsx?|json)$/.test(path)) return names;
  const patterns = [...QUOTED, isYaml ? YAML_WORD : KEY];
  content.split('\n').forEach((text, index) => {
    const columns = new Map<string, number>();
    const add = (name: string, at: number) => columns.set(name, Math.min(at + 1, columns.get(name) ?? Infinity));
    for (const { 0: name, index: at } of patterns.flatMap((pattern) => [...text.matchAll(pattern)])) add(name, at);
    for (const [name, column] of columns) {
      const lines = names.get(name) ?? [];
      lines.push({ line: index + 1, column, text: text.trim() });
      names.set(name, lines);
    }
  });
  return names;
}

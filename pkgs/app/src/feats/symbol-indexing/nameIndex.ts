/** Finds the lines that write a name, for the names in dialogue scripts, whose meaning only the code of the game knows. */

import { isGameFile } from '@periberri/builder/projectIndex';
import type { ProjectTextFile } from '../../types/project.ts';
import { readNames, type NameLine } from './readNames.ts';

type Files = Readonly<Record<string, Pick<ProjectTextFile, 'path' | 'content'>>>;

export class NameIndex {
  /** What was read from each file. A file is read when a name is first looked for in its text. */
  private readonly read = new Map<string, { readonly content: string; readonly names: ReadonlyMap<string, readonly NameLine[]> }>();

  /** The lines of `files` that write `name` as a whole string or as a key. */
  find(files: Files, name: string): (NameLine & { readonly path: string })[] {
    return Object.values(files).flatMap(({ path, content }) => {
      if (!isGameFile(path)) return [];
      let known = this.read.get(path);
      if (known?.content !== content) {
        known = { content, names: readNames(path, content) };
        this.read.set(path, known);
      }
      return (known.names.get(name) ?? []).map((line) => ({ path, ...line }));
    });
  }
}

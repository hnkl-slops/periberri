/** What Studio knows of the open project's folder on disk, and the order in which Studio works on that folder. */

import { ref } from 'valtio';
import type { ProjectEntry } from '../data/studioProject.ts';

export interface ProjectDiskRecord {
  /**
   * The text of each file as Studio last read it from disk or wrote it there. A file on disk that differs from it was
   * changed by another program.
   */
  readonly texts: Map<string, string>;
  /** The stamps of the assets, or `null` until they were read once. */
  assets: Readonly<Record<string, string>> | null;
  /** The problems already told, by file, with the text that had them. Each is told once. */
  readonly toldProblems: Map<string, string>;
  /** Ends when all work on the folder that was asked for so far is done. */
  lastTask: Promise<unknown>;
}

/** The record of a project whose folder holds `entries`. It sits in valtio's `ref()`, as no screen shows it. */
export function createDiskRecord(entries: readonly ProjectEntry[]): ProjectDiskRecord {
  return ref({
    texts: new Map(entries.map(({ path, content }) => [path, content])),
    assets: null,
    toldProblems: new Map(),
    lastTask: Promise.resolve(),
  });
}

/**
 * Runs `task` after the work on the same folder that was asked for before. Studio's own saves, renames and deletes and
 * the reading of outside changes go through here, so that none of them sees another half done.
 */
export function queueDiskTask<T>({ disk }: { disk: ProjectDiskRecord }, task: () => Promise<T>): Promise<T> {
  const result = disk.lastTask.then(task);
  disk.lastTask = result.catch(() => undefined);
  return result;
}

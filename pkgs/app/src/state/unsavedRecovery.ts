/**
 * Keeps a copy of unsaved edits in the private file system, so a crash or a killed tab does not lose them. The copy
 * follows the edits a moment later, is dropped once nothing is unsaved, and is offered back the next time the project
 * opens.
 */

import { parseSceneYaml, SCENE_FILE_SUFFIX, SKETCH_FILE_SUFFIX } from '@periberri/builder';
import { decodeScene } from '@periberri/core';
import { subscribe } from 'valtio';
import { readPrivateFile, removePrivateFile, writePrivateFile } from '../bridge/browserStorage.ts';
import { createEmptyScene, assignEntityIds, parseSketch, type ProjectEntry } from '../data/studioProject.ts';
import { addProjectTextFile } from './projectFiles.ts';
import type { EditableScene } from '../types/project.ts';
import { replaceSceneFrom } from './sceneEditing.ts';
import { appendLog, markDirty, serializeProjectDiskFiles, updateTextFile, type StudioState } from './studioStore.ts';

export interface UnsavedCopy {
  /** When the copy was written, as milliseconds since the epoch. */
  readonly savedAt: number;
  readonly files: readonly ProjectEntry[];
}

/** Where the copy for the project at `rootPath` is kept in the private file system. */
function copyPath(rootPath: string): string {
  return `/.periberri-studio/recovery/${encodeURIComponent(rootPath)}.json`;
}
/** How long edits settle before the copy is written, so typing does not write on every key. */
const WRITE_DELAY_MS = 800;

/** The copy of unsaved edits left for the project at `rootPath`, if any. */
export async function readUnsavedCopy(rootPath: string): Promise<UnsavedCopy | null> {
  const text = await readPrivateFile(copyPath(rootPath));
  return text === null ? null : (JSON.parse(text) as UnsavedCopy);
}

export async function dropUnsavedCopy(rootPath: string): Promise<void> {
  await removePrivateFile(copyPath(rootPath));
}

/** The unsaved files of the open project, as they would be saved. */
function unsavedFiles(state: StudioState): ProjectEntry[] {
  const dirty = new Set(state.dirtyFiles);
  return serializeProjectDiskFiles(state.project).filter((entry) => dirty.has(entry.path));
}

/**
 * Writes the copy whenever the open project's unsaved edits change, and drops it once they are saved or discarded.
 * Returns the function that stops watching.
 */
export function watchUnsavedEdits(state: StudioState): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastWritten = '';
  let watchedRoot = '';
  // Whether this session wrote a copy for `watchedRoot`. A copy left by a crash stays until the user answers for it.
  let wroteCopy = false;
  const keepCopy = (writing: Promise<void>) => {
    writing.catch((err: unknown) => {
      appendLog(state, 'Studio', 'warning', `Could not keep a copy of unsaved edits: ${String(err)}`);
    });
  };
  const flush = () => {
    timer = null;
    const { rootPath } = state.project;
    if (!state.projectOpen || rootPath === '') return;
    if (rootPath !== watchedRoot) {
      // A project is only left after its edits were saved or discarded, so its copy is no longer needed.
      if (wroteCopy) keepCopy(dropUnsavedCopy(watchedRoot));
      watchedRoot = rootPath;
      wroteCopy = false;
    }
    // Most changes to the store, such as the preview's tick, leave nothing to copy.
    if (state.dirtyFiles.length === 0 && !wroteCopy) return;
    const files = unsavedFiles(state);
    const key = `${rootPath}\0${JSON.stringify(files)}`;
    if (key === lastWritten) return;
    lastWritten = key;
    if (files.length > 0) {
      wroteCopy = true;
      keepCopy(writePrivateFile(copyPath(rootPath), JSON.stringify({ savedAt: Date.now(), files })));
    } else if (wroteCopy) {
      wroteCopy = false;
      keepCopy(dropUnsavedCopy(rootPath));
    }
  };
  const stop = subscribe(state, () => {
    if (timer === null) timer = setTimeout(flush, WRITE_DELAY_MS);
  });
  return () => {
    stop();
    if (timer !== null) clearTimeout(timer);
  };
}

/** The files in `copy` that differ from what the open project holds now. */
export function changedFiles(state: StudioState, copy: UnsavedCopy): ProjectEntry[] {
  const current = new Map(serializeProjectDiskFiles(state.project).map((entry) => [entry.path, entry.content]));
  return copy.files.filter((entry) => current.get(entry.path) !== entry.content);
}

/**
 * Puts the files of a copy back into the open project, each marked unsaved. A scene or level sketch that was
 * created in Studio and never saved is created again.
 */
export function restoreUnsavedFiles(state: StudioState, files: readonly ProjectEntry[]): void {
  const { project } = state;
  let restored = 0;
  for (const entry of files) {
    if (entry.path === project.scene?.path || (project.scene === null && entry.path.endsWith(SCENE_FILE_SUFFIX))) {
      project.scene ??= createEmptyScene(entry.path);
      const decoded = decodeScene(parseSceneYaml(entry.content), project.scene.definition.id);
      if (!decoded.scene) continue;
      const definition = structuredClone(decoded.scene) as EditableScene;
      assignEntityIds(definition, project.scene.definition);
      replaceSceneFrom(state, definition, 'external', 'Restore unsaved edits');
    } else if (
      entry.path === project.levelSketch?.path ||
      (project.levelSketch === null && entry.path.endsWith(SKETCH_FILE_SUFFIX))
    ) {
      const sketch = parseSketch(entry);
      if (!sketch) continue;
      project.levelSketch = sketch;
      markDirty(state, entry.path);
    } else if (entry.path in project.files) {
      updateTextFile(state, entry.path, entry.content);
    } else {
      // A file made in Studio and never saved.
      addProjectTextFile(state, entry.path, entry.content);
    }
    restored += 1;
  }
  appendLog(state, 'Studio', 'info', `Restored unsaved edits to ${restored} file(s).`);
}

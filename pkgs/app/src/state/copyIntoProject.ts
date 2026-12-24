/** Copying files and folders from elsewhere on the disk into the open project. */

import { MANIFEST_FILE } from '@periberri/builder';
import { copyIntoProjectOnDisk, readProjectDirectoryOnDisk } from '../bridge/tauriBridge.ts';
import { translateStatic } from '../locales/index.ts';
import { putTextFile } from './projectFiles.ts';
import { queueDiskTask } from './projectDiskRecord.ts';
import { refreshProjectFolder } from './projectFolder.ts';
import { appendLog, clearDirty, updateTextFile, type StudioState } from './studioStore.ts';

export type CopyResult =
  | { kind: 'copied'; paths: string[] }
  /** Nothing was copied yet, since these files are there already. */
  | { kind: 'exists'; paths: string[] }
  | { kind: 'refused'; reason: string };

/** Why the file at `path` cannot be replaced by a copy, or `null` when it can. */
function refusalForReplacing(state: StudioState, path: string): string | null {
  const { scene, levelSketch } = state.project;
  if ([MANIFEST_FILE, scene?.path, levelSketch?.path].includes(path)) return translateStatic('fileRefusal.inUse', { path });
  if (state.dirtyFiles.includes(path)) return translateStatic('fileRefusal.unsavedEdits', { path });
  return null;
}

/**
 * Copies the files and folders at `sources` into `folder` of the open project, which is empty for the project folder
 * itself, and opens the text files among them for editing.
 */
export function copyIntoProject(
  state: StudioState,
  sources: readonly string[],
  folder: string,
  replace: boolean,
): Promise<CopyResult> {
  return queueDiskTask(state.project, () => copyFiles(state, sources, folder, replace));
}

async function copyFiles(
  state: StudioState,
  sources: readonly string[],
  folder: string,
  replace: boolean,
): Promise<CopyResult> {
  const { project } = state;
  const { rootPath } = project;
  try {
    const { copied, existing } = await copyIntoProjectOnDisk(rootPath, sources, folder, state.dirtyFiles, replace);
    if (existing.length > 0) {
      const reason = existing.map((path) => refusalForReplacing(state, path)).find((refusal) => refusal !== null);
      return reason ? { kind: 'refused', reason } : { kind: 'exists', paths: existing };
    }
    if (state.project !== project) return { kind: 'copied', paths: copied };
    for (const { path, content } of (await readProjectDirectoryOnDisk(rootPath)) ?? []) {
      if (copied.includes(path)) takeCopiedText(state, path, content);
    }
    await refreshProjectFolder(state);
    appendLog(state, 'Studio', 'info', `Copied ${copied.length} file(s) into ${folder || rootPath}.`);
    return { kind: 'copied', paths: copied };
  } catch (err) {
    return { kind: 'refused', reason: err instanceof Error ? err.message : String(err) };
  }
}

/** Makes Studio hold a text file as it was just copied to disk. */
function takeCopiedText(state: StudioState, path: string, content: string): void {
  // Studio copied it, so it is no change of another program.
  state.project.disk.texts.set(path, content);
  if (!state.project.files[path]) {
    putTextFile(state, path, content);
    return;
  }
  updateTextFile(state, path, content);
  clearDirty(state, [path]);
}

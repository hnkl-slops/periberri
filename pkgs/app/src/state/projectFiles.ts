/**
 * Creating, renaming and deleting the project's files and folders. Folders are not stored: they are the paths of the
 * files under them, so a folder is renamed or deleted by changing every file it holds.
 *
 * A new file lives in the editor until it is saved. Renaming and deleting reach the project's storage at once, so the
 * preview, which also reads that storage, never runs a file under a name the editor no longer has.
 */

import { MANIFEST_FILE } from '@periberri/builder';
import {
  deleteProjectFileInStorage,
  isTauriEnvironment,
  renameProjectPathInStorage,
} from '../bridge/tauriBridge.ts';
import { inferFileKind } from '../data/studioProject.ts';
import { queueDiskTask } from './projectDiskRecord.ts';
import { listOtherFiles, projectFolder } from './projectFolder.ts';
import {
  appendLog,
  clearDirty,
  dropExternalConflicts,
  markDirty,
  setManifestValue,
  showScriptFile,
  writeProjectFile,
  type StudioState,
} from './studioStore.ts';
import { translateStatic } from '../locales/index.ts';

/** `raw` as a path inside the project, without a leading slash, or `null` when it leaves the project or is empty. */
function projectPathFrom(raw: string): string | null {
  const segments = raw.trim().replace(/^\/+/, '').split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  return segments.join('/');
}

/** Every file path Studio holds: the text files, the scene and the level sketch. */
function knownPaths(state: StudioState): string[] {
  const { files, scene, levelSketch } = state.project;
  return [...Object.keys(files), ...(scene ? [scene.path] : []), ...(levelSketch ? [levelSketch.path] : [])];
}

/** The files a rename of `path` moves: the file itself, or every file under the folder `path`, the scene included. */
function filesToMove(state: StudioState, path: string, isFolder: boolean): string[] {
  return isFolder ? knownPaths(state).filter((known) => known.startsWith(`${path}/`)) : [path];
}

/**
 * The files a delete of `path` removes: the file itself, or the files the tree shows under the folder `path`. The scene and the
 * level sketch are not shown in the file tree, so a folder delete leaves them.
 */
export function filesToDelete(state: StudioState, path: string, isFolder: boolean): string[] {
  if (!isFolder) return [path];
  // Outside the desktop app, Studio cannot change the folder those files are in.
  const otherFiles = isTauriEnvironment() ? listOtherFiles(state.project, projectFolder.files) : [];
  return [...Object.keys(state.project.files), ...otherFiles].filter((known) => known.startsWith(`${path}/`));
}

/** Why no text file can be made at `rawPath`, or `null` when one can. */
export function refuseNewFile(state: StudioState, rawPath: string): string | null {
  const path = projectPathFrom(rawPath);
  if (path === null) return translateStatic('fileRefusal.badPath');
  if (knownPaths(state).includes(path)) return translateStatic('fileRefusal.exists', { path });
  return null;
}

/** Adds a text file to the open project as an unsaved file. */
export function addProjectTextFile(state: StudioState, path: string, content: string): void {
  putTextFile(state, path, content);
  markDirty(state, path);
}

/** Makes Studio hold a text file at `path`, which it did not hold before. */
export function putTextFile(state: StudioState, path: string, content: string): void {
  const kind = inferFileKind(path);
  state.project.files[path] = { path, kind, content };
  if (kind === 'pbtalk') {
    state.lspService.openDocument(path, content, 1);
    state.lspDiagnostics[path] = state.lspService.getDiagnostics(path);
  }
}

/** Takes text files out of the editor, with their tabs and their unsaved edits. */
export function forgetTextFiles(state: StudioState, paths: readonly string[]): void {
  const { files } = state.project;
  for (const path of paths) {
    if (files[path]?.kind === 'pbtalk') {
      state.lspService.closeDocument(path);
      delete state.lspDiagnostics[path];
    }
    delete files[path];
  }
  clearDirty(state, paths);
  dropExternalConflicts(state, paths);
  state.editorLayers = state.editorLayers.filter((layer) => layer.kind !== 'file' || !paths.includes(layer.path));
  if (state.previewedFile !== null && paths.includes(state.previewedFile)) state.previewedFile = null;
  if (paths.includes(state.activeScriptPath)) {
    showScriptFile(state, state.openScriptPaths.find((open) => !paths.includes(open)) ?? MANIFEST_FILE);
  }
  state.openScriptPaths = state.openScriptPaths.filter((open) => !paths.includes(open));
}

/** Makes an empty text file at `rawPath` and opens it in the Scripts tab. Returns why it was refused, or `null`. */
export function createProjectFile(state: StudioState, rawPath: string): string | null {
  const refusal = refuseNewFile(state, rawPath);
  if (refusal) return refusal;
  const path = projectPathFrom(rawPath)!;
  addProjectTextFile(state, path, '');
  showScriptFile(state, path);
  appendLog(state, 'Studio', 'info', `Created ${path}. Save to write it.`);
  return null;
}

/** Moves what Studio holds at `from` to `to`, keeping its unsaved state, and follows it in periberri.yaml. */
function moveInEditor(state: StudioState, from: string, to: string): void {
  const { project } = state;
  const file = project.files[from];
  if (file) {
    delete project.files[from];
    file.path = to;
    project.files[to] = file;
    if (file.kind === 'pbtalk') {
      state.lspService.closeDocument(from);
      delete state.lspDiagnostics[from];
      state.lspService.openDocument(to, file.content, 1);
      state.lspDiagnostics[to] = state.lspService.getDiagnostics(to);
    }
  }
  if (project.scene?.path === from) project.scene.path = to;
  if (project.levelSketch?.path === from) project.levelSketch.path = to;
  state.dirtyFiles = state.dirtyFiles.map((path) => (path === from ? to : path));
  state.externalConflicts = state.externalConflicts.map((conflict) => (conflict.path === from ? { ...conflict, path: to } : conflict));
  const { texts } = project.disk;
  const onDisk = texts.get(from);
  if (onDisk !== undefined) {
    texts.delete(from);
    texts.set(to, onDisk);
  }
  if (state.activeScriptPath === from) state.activeScriptPath = to;
  if (state.previewedFile === from) state.previewedFile = to;
  state.openScriptPaths = state.openScriptPaths.map((path) => (path === from ? to : path));
  for (const layer of state.editorLayers) if (layer.kind === 'file' && layer.path === from) layer.path = to;
  if (project.manifest.entryScript === from) setManifestValue(state, ['entryScript'], to);
  if (project.manifest.entryScene === from) setManifestValue(state, ['entryScene'], to);
}

/**
 * Renames the file or folder at `from` to `rawTo`, in storage and in the editor. A folder's files keep their places
 * under it. Returns why it was refused or failed, or `null`.
 */
export function renameProjectEntry(
  state: StudioState,
  from: string,
  rawTo: string,
  isFolder: boolean,
): Promise<string | null> {
  return queueDiskTask(state.project, () => moveProjectEntry(state, from, rawTo, isFolder));
}

async function moveProjectEntry(
  state: StudioState,
  from: string,
  rawTo: string,
  isFolder: boolean,
): Promise<string | null> {
  const to = projectPathFrom(rawTo);
  if (to === null) return translateStatic('fileRefusal.badPath');
  if (to === from) return null;
  if (from === MANIFEST_FILE) return translateStatic('fileRefusal.manifestStays', { path: MANIFEST_FILE });
  if (isFolder && to.startsWith(`${from}/`)) return translateStatic('fileRefusal.intoItself');
  const moves = filesToMove(state, from, isFolder).map((path) => [path, isFolder ? to + path.slice(from.length) : to] as const);
  const known = new Set(knownPaths(state));
  const taken = moves.find(([, target]) => known.has(target));
  if (taken) return translateStatic('fileRefusal.exists', { path: taken[1] });
  if (!isFolder) {
    const kind = inferFileKind(to);
    if (kind !== inferFileKind(from)) return translateStatic('fileRefusal.keepsExtension');
  }

  const failure = await renameProjectPathInStorage(state.project.rootPath, from, to);
  if (failure) return translateStatic('fileRefusal.couldNotRename', { path: from, reason: failure });
  const manifestBefore = state.project.files[MANIFEST_FILE]?.content;
  for (const [path, target] of moves) moveInEditor(state, path, target);
  appendLog(state, 'Studio', 'info', `Renamed ${from} to ${to}.`);
  const manifest = state.project.files[MANIFEST_FILE];
  if (manifest && manifest.content !== manifestBefore) await saveManifest(state, manifest.content);
  return null;
}

/**
 * Writes periberri.yaml after a rename changed the entry it names. The renamed file is already in storage, so a
 * periberri.yaml left unsaved would point the project at a file that is gone.
 */
async function saveManifest(state: StudioState, content: string): Promise<void> {
  const res = await writeProjectFile(state, MANIFEST_FILE, content);
  if (!res.ok) {
    appendLog(state, 'Studio', 'error', `Could not save ${MANIFEST_FILE}. Save it before closing the project.`);
    return;
  }
  if (res.via !== 'memory-sandbox') clearDirty(state, [MANIFEST_FILE]);
}

/**
 * Deletes the files `filesToDelete` names from storage and from the editor. periberri.yaml and the entry script are
 * refused. Returns why it was refused or failed, or `null`.
 */
export function deleteProjectEntry(state: StudioState, path: string, isFolder: boolean): Promise<string | null> {
  return queueDiskTask(state.project, () => removeProjectEntry(state, path, isFolder));
}

async function removeProjectEntry(state: StudioState, path: string, isFolder: boolean): Promise<string | null> {
  const targets = filesToDelete(state, path, isFolder);
  if (targets.includes(MANIFEST_FILE)) return translateStatic('fileRefusal.manifestNeeded', { path: MANIFEST_FILE });
  const { project } = state;
  const entry = project.manifest.entryScript;
  if (entry !== undefined && targets.includes(entry)) {
    return translateStatic('fileRefusal.entryScript', { path: entry, manifest: MANIFEST_FILE });
  }
  for (const target of targets) {
    const failure = await deleteProjectFileInStorage(project.rootPath, target);
    if (failure) return translateStatic('fileRefusal.couldNotDelete', { path: target, reason: failure });
    project.disk.texts.delete(target);
    forgetTextFiles(state, [target]);
  }
  appendLog(state, 'Studio', 'info', `Deleted ${path}.`);
  return null;
}

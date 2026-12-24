/**
 * Takes over what other programs change in the open project's folder. Each time, the folder is compared with what
 * Studio last knew of it, so Studio's own saves are no change, and a branch switch is taken over at once. Files with
 * unsaved edits are left as they are until the user chooses between the two versions.
 */

import { MANIFEST_FILE } from '@periberri/builder';
import { readProjectDisk, type ProjectDiskState } from '../bridge/tauriBridge.ts';
import { isRecord } from '../data/isRecord.ts';
import {
  chooseSceneFile,
  chooseSketchFile,
  decodeManifestText,
  parseSceneDefinition,
  parseSketch,
  sceneFingerprint,
  type SceneFileDiagnostic,
} from '../data/studioProject.ts';
import { translateStatic } from '../locales/index.ts';
import { queueDiskTask } from './projectDiskRecord.ts';
import { forgetTextFiles, putTextFile } from './projectFiles.ts';
import { replaceSceneFrom } from './sceneEditing.ts';
import { closeScene, describeSceneProblem, switchScene } from './sceneSwitching.ts';
import {
  appendLog,
  clearDirty,
  dropExternalConflicts,
  logSceneDiagnostics,
  replaceFileText,
  runProjectBuild,
  serializeProjectDiskFiles,
  type ExternalConflict,
  type StudioState,
} from './studioStore.ts';

/** The pipeline writes it beside the manifest each time a step ran, which a preview does too. */
const PIPELINE_LOCK_FILE = 'periberri.lock.yaml';

/** What could not be taken over from disk, in words for the user. */
export type DiskProblems = readonly string[];

/** Reads the open project's folder and takes over what other programs changed in it. Returns the new problems. */
export function takeExternalChanges(state: StudioState): Promise<DiskProblems> {
  const { project } = state;
  return queueDiskTask(project, async () => {
    let found: ProjectDiskState | null;
    try {
      found = await readProjectDisk(project.rootPath);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const problem = translateStatic('external.folderUnreadable', { path: project.rootPath, reason });
      return tellProblem(state, project.rootPath, reason, problem) ? [problem] : [];
    }
    // Another project was opened while this one was read.
    if (!found || state.project !== project) return [];
    return applyDiskState(state, found);
  });
}

/**
 * Settles the conflict of `path`: `disk` drops the user's edits for what is on disk now, and `mine` keeps them to be
 * saved over it. Returns the problems that kept it from being settled.
 */
export function resolveExternalConflict(state: StudioState, path: string, choice: 'disk' | 'mine'): Promise<DiskProblems> {
  const { project } = state;
  return queueDiskTask(project, async () => {
    const found = await readProjectDisk(project.rootPath);
    if (!found || state.project !== project) return [];
    if (found.unreadable.includes(path)) return [translateStatic('external.fileUnreadable', { path })];
    if (choice === 'disk') return applyDiskState(state, found, path);

    const text = found.files.find((file) => file.path === path)?.content;
    if (text === undefined) project.disk.texts.delete(path);
    else project.disk.texts.set(path, text);
    // Undoing every edit no longer brings back what is on disk.
    if (project.scene?.path === path) project.scene.savedFingerprint = '';
    dropExternalConflicts(state, [path]);
    return [];
  });
}

/** Tells a problem of `path` in the Console, unless it was told for the same `text` before. */
function tellProblem(state: StudioState, path: string, text: string, problem: string): boolean {
  const { toldProblems } = state.project.disk;
  if (toldProblems.get(path) === text) return false;
  toldProblems.set(path, text);
  appendLog(state, 'Studio', 'warning', problem);
  return true;
}

/**
 * Makes Studio hold what `found` says is on disk. `takeOver` is a file whose unsaved edits the user gave up. A file
 * that cannot be used, such as a half-written scene, leaves what Studio holds in place and is tried again next time.
 */
export function applyDiskState(state: StudioState, found: ProjectDiskState, takeOver?: string): DiskProblems {
  const { project } = state;
  const { texts } = project.disk;
  const onDisk = new Map(found.files.map(({ path, content }) => [path, content]));
  const mine = new Map(
    state.dirtyFiles.length > 0 ? serializeProjectDiskFiles(project).map(({ path, content }) => [path, content]) : [],
  );
  const conflicts: ExternalConflict[] = state.externalConflicts.filter(({ path }) => found.unreadable.includes(path));
  const problems: string[] = [];
  const applied: string[] = [];
  const removed: string[] = [];
  const { entryScene } = project.manifest;

  const report = (path: string, problem: string) => {
    if (path === takeOver) project.disk.toldProblems.delete(path);
    if (tellProblem(state, path, onDisk.get(path) ?? '', problem)) problems.push(problem);
  };

  // periberri.yaml goes first, since it names the scene to open.
  const paths = [...new Set([MANIFEST_FILE, ...onDisk.keys(), ...texts.keys()])];
  for (const path of paths) {
    if (found.unreadable.includes(path)) continue;
    const text = onDisk.get(path);
    const isDirty = state.dirtyFiles.includes(path);
    if (path !== takeOver) {
      if (text === texts.get(path)) continue;
      if (isDirty && text !== undefined && text === mine.get(path)) {
        texts.set(path, text);
        if (project.scene?.path === path) markSceneSaved(state, text);
        clearDirty(state, [path]);
        continue;
      }
    }
    const isTaken = (path === takeOver || !isDirty) && takeFile(state, path, text, removed, report);
    if (!isTaken) {
      if (isDirty) conflicts.push({ path, kind: text === undefined ? 'deleted' : 'changed' });
      continue;
    }
    if (text === undefined) texts.delete(path);
    else texts.set(path, text);
    clearDirty(state, [path]);
    applied.push(path);
  }
  if (removed.length > 0) forgetTextFiles(state, removed);

  // A preview runs the pipeline first. What the pipeline writes must not start the next preview, and is Studio's own.
  const outputs = listPipelineOutputs(project.manifest.pipeline);
  const isGenerated = (path: string) =>
    path === PIPELINE_LOCK_FILE || outputs.some((output) => path === output || path.startsWith(`${output}/`));

  if (applied.length > 0) {
    openMissingScene(state, project.manifest.entryScene !== entryScene, report);
    openMissingSketch(state);
    const { locales, defaultLocale } = project.manifest;
    if (!locales.includes(state.activePreviewLocale)) state.activePreviewLocale = defaultLocale;
    runProjectBuild(state);
    const news = applied.filter((path) => !isGenerated(path));
    const more = news.length > 5 ? ', …' : '';
    if (news.length > 0) {
      appendLog(state, 'Studio', 'info', `Read ${news.length} file(s) changed outside Studio: ${news.slice(0, 5).join(', ')}${more}`);
    }
  }

  if (JSON.stringify(conflicts) !== JSON.stringify(state.externalConflicts)) state.externalConflicts = conflicts;
  if (conflicts.length === 0) state.askingAboutConflicts = false;

  const changedAssets = compareStamps(project.disk.assets ?? found.assets, found.assets);
  project.disk.assets = found.assets;
  // The game keeps running while periberri.yaml is half-written.
  const isBroken = (path: string) => path === MANIFEST_FILE && project.disk.toldProblems.get(path) === texts.get(path);
  if ([...applied, ...changedAssets].some((path) => !isGenerated(path) && !isBroken(path))) state.hotReloadNonce += 1;
  return problems;
}

/** Takes over one file, or puts it into `removed` when it is gone. Returns `false` when it cannot be used. */
function takeFile(
  state: StudioState,
  path: string,
  text: string | undefined,
  removed: string[],
  report: (path: string, problem: string) => void,
): boolean {
  const { project } = state;
  if (path === project.scene?.path) {
    if (text !== undefined) return takeScene(state, text, report);
    closeScene(state);
    return true;
  }
  if (path === project.levelSketch?.path) {
    const sketch = text === undefined ? null : parseSketch({ path, content: text });
    if (text !== undefined && !sketch) {
      report(path, translateStatic('external.sketchBroken', { path }));
      return false;
    }
    project.levelSketch = sketch;
    return true;
  }
  if (text === undefined) {
    if (path === MANIFEST_FILE) {
      report(path, translateStatic('external.manifestGone', { path }));
      return false;
    }
    removed.push(path);
    return true;
  }
  if (path === MANIFEST_FILE) {
    try {
      decodeManifestText(project.rootPath, text);
    } catch (err) {
      report(path, translateStatic('external.manifestBroken', { path, reason: err instanceof Error ? err.message : String(err) }));
    }
  }
  if (!replaceFileText(state, path, text)) putTextFile(state, path, text);
  return true;
}

/** Puts the text of the open scene's file into the open scene. */
function takeScene(state: StudioState, text: string, report: (path: string, problem: string) => void): boolean {
  const { scene } = state.project;
  if (!scene) return false;
  const { definition, diagnostics } = parseSceneDefinition({ path: scene.path, content: text }, scene.definition);
  if (!definition) {
    report(scene.path, describeSceneProblem(scene.path, diagnostics));
    return false;
  }
  replaceSceneFrom(state, definition, 'external', 'Change outside Studio');
  scene.fileOrder = definition.entities.map((entity) => entity.id!);
  markSceneSaved(state, text);
  state.project.sceneDiagnostics = diagnostics;
  logSceneDiagnostics(state, diagnostics);
  return true;
}

/** Makes `text` what the open scene is saved as now. */
function markSceneSaved(state: StudioState, text: string): void {
  const { scene } = state.project;
  if (!scene) return;
  scene.savedText = text;
  scene.savedFingerprint = sceneFingerprint(scene.definition);
}

/**
 * Opens the project's scene for editing when none is open, as after its file was renamed, or when periberri.yaml names
 * another one now. A scene with unsaved edits stays open.
 */
function openMissingScene(
  state: StudioState,
  entrySceneChanged: boolean,
  report: (path: string, problem: string) => void,
): void {
  const { project } = state;
  const { scene, files } = project;
  if (scene && (!entrySceneChanged || state.dirtyFiles.includes(scene.path))) return;
  const path = chooseSceneFile([...Object.keys(files), ...(scene ? [scene.path] : [])], project.manifest.entryScene);
  if (path === undefined || path === scene?.path || state.dirtyFiles.includes(path)) return;
  const problem = switchScene(state, path);
  if (problem) report(path, problem);
}

/** Opens the project's level sketch for editing when none is open. */
function openMissingSketch(state: StudioState): void {
  const { project } = state;
  if (project.levelSketch) return;
  const path = chooseSketchFile(Object.keys(project.files));
  if (path === undefined || state.dirtyFiles.includes(path)) return;
  const sketch = parseSketch({ path, content: project.files[path]!.content });
  if (!sketch) return;
  forgetTextFiles(state, [path]);
  project.levelSketch = sketch;
}

/** The paths whose stamp differs between `before` and `after`. */
function compareStamps(before: Readonly<Record<string, string>>, after: Readonly<Record<string, string>>): string[] {
  return Object.keys({ ...before, ...after }).filter((path) => before[path] !== after[path]);
}

/** The files and folders the steps of a manifest's `pipeline` write. */
function listPipelineOutputs(pipeline: unknown): string[] {
  if (!isRecord(pipeline)) return [];
  return Object.values(pipeline)
    .flatMap((step) => (isRecord(step) && Array.isArray(step['outputs']) ? step['outputs'] : []))
    .filter((output): output is string => typeof output === 'string')
    .map((output) => output.replace(/^\.\//, '').replace(/\/+$/, ''));
}

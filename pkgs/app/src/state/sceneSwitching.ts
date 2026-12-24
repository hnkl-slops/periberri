/** Chooses which scene of the project is open in the Scene tab. The others are text files meanwhile. */

import type { OpenedProject, SceneFileDiagnostic } from '../data/studioProject.ts';
import { parseScene, sceneFingerprint, serializeScene } from '../data/studioProject.ts';
import { translateStatic } from '../locales/index.ts';
import type { StudioSceneFile } from '../types/project.ts';
import { forgetTextFiles, putTextFile } from './projectFiles.ts';
import { showSceneHistory } from './sceneEditing.ts';
import { addExternalConflict, logSceneDiagnostics, markDirty, type StudioState } from './studioStore.ts';

/** A scene that was open, with its undo history. It can be opened again as long as its file still has `text`. */
interface LeftScene {
  readonly scene: StudioSceneFile;
  readonly diagnostics: readonly SceneFileDiagnostic[];
  readonly selection: string[];
  readonly text: string;
}

const leftScenes = new WeakMap<OpenedProject, Map<string, LeftScene>>();

export function describeSceneProblem(path: string, diagnostics: readonly SceneFileDiagnostic[]): string {
  const reason = diagnostics.find(({ severity }) => severity === 'error')?.message ?? '';
  return translateStatic('external.sceneBroken', { path, reason });
}

export function closeScene(state: StudioState): void {
  state.project.scene = null;
  state.project.sceneDiagnostics = [];
  state.sceneHistory = { undo: null, redo: null };
  state.selectedTreeIds = ['scene-root'];
}

/**
 * Opens the scene file at `path` in place of the open one. Unsaved edits of both stay, and a scene that was open before
 * keeps its undo history. Returns why it cannot be opened, or `null`.
 */
export function switchScene(state: StudioState, path: string): string | null {
  const { project } = state;
  const file = project.files[path];
  if (!file) return null;
  const left = leftScenes.get(project) ?? new Map<string, LeftScene>();
  leftScenes.set(project, left);

  const known = left.get(path);
  const isKnown = known?.text === file.content;
  const opened = isKnown ? known : parseScene({ path, content: file.content });
  if (!opened.scene) return describeSceneProblem(path, opened.diagnostics);

  const isDirty = state.dirtyFiles.includes(path);
  const conflict = state.externalConflicts.find((entry) => entry.path === path);
  if (project.scene) {
    const { scene, sceneDiagnostics: diagnostics } = project;
    const text = state.dirtyFiles.includes(scene.path) ? serializeScene(scene) : scene.savedText;
    left.set(scene.path, { scene, diagnostics, selection: [...state.selectedTreeIds], text });
    closeScene(state);
    putTextFile(state, scene.path, text);
  }
  left.delete(path);
  forgetTextFiles(state, [path]);

  const { scene } = opened;
  if (!isDirty) {
    scene.savedText = file.content;
    scene.savedFingerprint = sceneFingerprint(scene.definition);
  } else if (!isKnown || project.disk.texts.get(path) !== scene.savedText) {
    // Undoing every edit does not bring back what is on disk.
    scene.savedFingerprint = '';
  }
  project.scene = scene;
  project.sceneDiagnostics = opened.diagnostics;
  if (isDirty) markDirty(state, path);
  if (conflict) addExternalConflict(state, conflict);
  showSceneHistory(state);
  state.selectedTreeIds = isKnown ? known.selection : ['scene-root'];
  if (!isKnown) logSceneDiagnostics(state, opened.diagnostics);
  return null;
}

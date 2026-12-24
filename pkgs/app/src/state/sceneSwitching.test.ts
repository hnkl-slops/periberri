import { beforeEach, describe, expect, it } from 'vitest';
import { buildProjectFromEntries } from '../data/studioProject.ts';
import { addSceneEntity, undoSceneEdit } from './sceneEditing.ts';
import { switchScene } from './sceneSwitching.ts';
import { createStudioStore, loadProjectIntoStore, serializeProjectDiskFiles, updateTextFile, type StudioState } from './studioStore.ts';

const HALL = 'content/main/scenes/hall.scene.yaml';
const CAVE = 'content/main/scenes/cave.scene.yaml';
const HALL_TEXT = '# The hall\nid: hall\nentities:\n  - name: Door\n';
const CAVE_TEXT = '# The cave\nid: cave\nentities:\n  - name: Bat\n';

let state: StudioState;
beforeEach(() => {
  state = createStudioStore();
  const files = { 'periberri.yaml': `name: Two\nentryScene: ${HALL}\n`, [HALL]: HALL_TEXT, [CAVE]: CAVE_TEXT };
  const entries = Object.entries(files).map(([path, content]) => ({ path, content }));
  loadProjectIntoStore(state, buildProjectFromEntries('projects/two', entries, true));
});

const names = () => state.project.scene!.definition.entities.map(({ name }) => name);
const textOf = (path: string) => serializeProjectDiskFiles(state.project).find((file) => file.path === path)!.content;

describe('switchScene', () => {
  it('opens another scene, and leaves the files as they are', () => {
    expect(switchScene(state, CAVE)).toBeNull();
    expect(state.project.scene?.path).toBe(CAVE);
    expect(names()).toEqual(['Bat']);
    expect(Object.keys(state.project.files).toSorted()).toEqual([HALL, 'periberri.yaml']);
    expect([textOf(HALL), textOf(CAVE)]).toEqual([HALL_TEXT, CAVE_TEXT]);
    expect(state.project.manifest.entryScene).toBe(HALL);
    expect(state.dirtyFiles).toEqual([]);
  });

  it('keeps unsaved edits and the undo history of the scene that is left', () => {
    addSceneEntity(state);
    const edited = textOf(HALL);
    const [added] = state.selectedTreeIds;
    switchScene(state, CAVE);
    expect(state.dirtyFiles).toEqual([HALL]);
    expect(textOf(HALL)).toBe(edited);
    expect(state.sceneHistory.undo).toBeNull();
    expect(undoSceneEdit(state)).toBe(false);

    switchScene(state, HALL);
    expect(state.dirtyFiles).toEqual([HALL]);
    expect(state.selectedTreeIds).toEqual([added]);
    expect(undoSceneEdit(state)).toBe(true);
    expect(names()).toEqual(['Door']);
    expect(state.dirtyFiles).toEqual([]);
  });

  it('reads a scene again whose text was edited meanwhile, and keeps it unsaved', () => {
    addSceneEntity(state);
    switchScene(state, CAVE);
    updateTextFile(state, HALL, HALL_TEXT.replace('Door', 'Gate'));
    switchScene(state, HALL);
    expect(names()).toEqual(['Gate']);
    expect(state.dirtyFiles).toEqual([HALL]);
    expect(textOf(HALL)).toContain('# The hall');

    addSceneEntity(state);
    undoSceneEdit(state);
    expect(state.dirtyFiles).toEqual([HALL]);
  });

  it('takes a scene for saved that was saved while another one was open', () => {
    addSceneEntity(state);
    switchScene(state, CAVE);
    state.project.disk.texts.set(HALL, textOf(HALL));
    state.dirtyFiles = [];
    switchScene(state, HALL);
    expect(state.dirtyFiles).toEqual([]);
    undoSceneEdit(state);
    expect(state.dirtyFiles).toEqual([HALL]);
  });

  it('stays in the open scene when the other one cannot be read', () => {
    updateTextFile(state, CAVE, 'id: [');
    expect(switchScene(state, CAVE)).toContain(CAVE);
    expect(state.project.scene?.path).toBe(HALL);
    expect(CAVE in state.project.files).toBe(true);
  });
});

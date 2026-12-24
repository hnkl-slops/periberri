import { describe, expect, it } from 'vitest';
import { createProjectFromTemplate } from '../data/projectTemplates.ts';
import { addSceneEntity, renameSceneEntity, undoSceneEdit } from './sceneEditing.ts';
import { createStudioStore, loadProjectIntoStore, serializeProjectDiskFiles } from './studioStore.ts';
import { changedFiles, restoreUnsavedFiles } from './unsavedRecovery.ts';

function openedStore() {
  const store = createStudioStore();
  loadProjectIntoStore(store, createProjectFromTemplate('blank', 'Recovery Test'));
  return store;
}

/** The unsaved files of `store`, as the copy keeps them. */
function collectUnsavedCopy(store: ReturnType<typeof createStudioStore>) {
  const dirty = new Set(store.dirtyFiles);
  return { savedAt: 0, files: serializeProjectDiskFiles(store.project).filter((f) => dirty.has(f.path)) };
}

describe('unsaved edits recovery', () => {
  it('brings back the scene and text edits of a copy, marked unsaved', () => {
    const before = openedStore();
    const door = addSceneEntity(before);
    renameSceneEntity(before, door.id!, 'Door');
    const script = Object.keys(before.project.files).find((path) => path.endsWith('.ts'))!;
    before.project.files[script]!.content += '\n// edited';
    before.dirtyFiles.push(script);
    const copy = collectUnsavedCopy(before);

    const after = openedStore();
    const files = changedFiles(after, copy);
    expect(files.map((f) => f.path).sort()).toEqual([after.project.scene!.path, script].sort());

    restoreUnsavedFiles(after, files);
    expect(after.project.scene!.definition.entities.map((e) => e.name)).toContain('Door');
    expect(after.project.files[script]!.content).toContain('// edited');
    expect(after.dirtyFiles.sort()).toEqual([after.project.scene!.path, script].sort());
    expect(changedFiles(after, copy)).toEqual([]);
  });

  it('creates again a scene that was made in Studio and never saved', () => {
    const before = createStudioStore();
    loadProjectIntoStore(before, createProjectFromTemplate('blank', 'Recovery Test'));
    before.project.scene = null;
    addSceneEntity(before);
    const after = createStudioStore();
    loadProjectIntoStore(after, createProjectFromTemplate('blank', 'Recovery Test'));
    after.project.scene = null;

    restoreUnsavedFiles(after, changedFiles(after, collectUnsavedCopy(before)));
    expect(after.project.scene!.definition.entities).toHaveLength(1);
    expect(after.dirtyFiles).toEqual([before.project.scene!.path]);
  });

  it('brings back a text file that was made in Studio and never saved', () => {
    const after = createStudioStore();
    loadProjectIntoStore(after, createProjectFromTemplate('blank', 'Recovery Test'));
    restoreUnsavedFiles(after, [{ path: 'src/ai/bot.ts', content: 'export const bot = 1;' }]);
    expect(after.project.files['src/ai/bot.ts']).toMatchObject({ kind: 'ts', content: 'export const bot = 1;' });
    expect(after.dirtyFiles).toEqual(['src/ai/bot.ts']);
  });

  it('keeps a restore out of the undo history', () => {
    const before = openedStore();
    addSceneEntity(before);
    const after = openedStore();
    restoreUnsavedFiles(after, changedFiles(after, collectUnsavedCopy(before)));
    expect(undoSceneEdit(after)).toBe(false);
    expect(after.project.scene!.definition.entities).toHaveLength(before.project.scene!.definition.entities.length);
  });
});

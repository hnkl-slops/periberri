import { describe, expect, it } from 'vitest';
import { createProjectFromTemplate } from '../data/projectTemplates.ts';
import { createProjectFile, deleteProjectEntry, renameProjectEntry } from './projectFiles.ts';
import { createStudioStore, loadProjectIntoStore } from './studioStore.ts';

function openedStore() {
  const store = createStudioStore();
  loadProjectIntoStore(store, createProjectFromTemplate('3d-arena', 'File Ops'));
  return store;
}

describe('project files', () => {
  it('creates an unsaved file in new folders, and refuses paths Studio cannot hold', () => {
    const store = openedStore();
    expect(createProjectFile(store, '/src/ai/bot.ts')).toBeNull();
    expect(store.project.files['src/ai/bot.ts']).toMatchObject({ kind: 'ts', content: '' });
    expect(store.dirtyFiles).toEqual(['src/ai/bot.ts']);
    expect(store.activeScriptPath).toBe('src/ai/bot.ts');

    expect(createProjectFile(store, 'src/ai/bot.ts')).toContain('already exists');
    expect(createProjectFile(store, 'src/../escape.ts')).not.toBeNull();
    for (const path of ['LICENSE', 'notes/plan.md', 'content/main/scenes/second.scene.yaml']) {
      expect(createProjectFile(store, path)).toBeNull();
    }
    expect(store.project.files['LICENSE']!.kind).toBe('text');
  });

  it('renames a file with its unsaved edits, and keeps periberri.yaml pointing at the entry script', async () => {
    const store = openedStore();
    const entry = store.project.manifest.entryScript!;
    store.project.files[entry]!.content += '\n// edited';
    store.dirtyFiles.push(entry);
    store.activeScriptPath = entry;

    expect(await renameProjectEntry(store, entry, 'src/boot.ts', false)).toBeNull();
    expect(store.project.files[entry]).toBeUndefined();
    expect(store.project.files['src/boot.ts']!.content).toContain('// edited');
    expect(store.dirtyFiles).toContain('src/boot.ts');
    expect(store.activeScriptPath).toBe('src/boot.ts');
    expect(store.project.manifest.entryScript).toBe('src/boot.ts');

    expect(store.project.files['periberri.yaml']!.content).toContain('src/boot.ts');

    expect(await renameProjectEntry(store, 'src/boot.ts', 'src/boot.pbtalk', false)).not.toBeNull();
    expect(await deleteProjectEntry(store, 'src/boot.ts', false)).toContain('entry script');
    expect(await renameProjectEntry(store, 'periberri.yaml', 'game.yaml', false)).not.toBeNull();
  });

  it('renames a folder by moving every file under it, the scene included', async () => {
    const store = openedStore();
    const scenePath = store.project.scene!.path;
    const folder = scenePath.slice(0, scenePath.indexOf('/'));
    expect(await renameProjectEntry(store, folder, 'stages', true)).toBeNull();
    expect(store.project.scene!.path).toBe(`stages${scenePath.slice(folder.length)}`);
    expect(store.project.manifest.entryScene).toBe(store.project.scene!.path);
    expect(await renameProjectEntry(store, 'stages', 'stages/inner', true)).not.toBeNull();
  });

  it('deletes the text files under a folder, but leaves the scene and periberri.yaml', async () => {
    const store = openedStore();
    const scenePath = store.project.scene!.path;
    expect(await deleteProjectEntry(store, scenePath.slice(0, scenePath.indexOf('/')), true)).toBeNull();
    expect(store.project.scene?.path).toBe(scenePath);

    createProjectFile(store, 'src/ai/bot.ts');
    createProjectFile(store, 'src/ai/path.ts');
    expect(await deleteProjectEntry(store, 'src/ai', true)).toBeNull();
    expect(Object.keys(store.project.files).filter((path) => path.startsWith('src/ai/'))).toEqual([]);
    expect(store.dirtyFiles).toEqual([]);
    expect(store.autoSaveStatus).toBe('saved');
    expect(await deleteProjectEntry(store, 'periberri.yaml', false)).not.toBeNull();
  });
});

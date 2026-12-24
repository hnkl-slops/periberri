import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProjectFromTemplate } from '../data/projectTemplates.ts';
import { copyIntoProject } from './copyIntoProject.ts';
import { filesToDelete } from './projectFiles.ts';
import { listOtherFiles, projectFolder, refreshProjectFolder } from './projectFolder.ts';
import { createStudioStore, loadProjectIntoStore, updateTextFile } from './studioStore.ts';

/** A disk that `copy_into_project` of the desktop app changes. Every source has its own path as its content. */
const disk = new Map<string, string>();

function runCommand(command: string, args: { sources?: string[]; folder?: string; unsaved?: string[]; replace?: boolean }) {
  if (command === 'list_project_files') return [...disk.keys()];
  if (command === 'read_project_dir') return [...disk].filter(([path]) => !path.endsWith('.png')).map(([path, content]) => ({ path, content }));
  if (command !== 'copy_into_project') throw new Error(`unexpected ${command}`);
  const copies = args.sources!.map((source) => {
    const name = source.slice(source.lastIndexOf('/') + 1);
    return { path: args.folder ? `${args.folder}/${name}` : name, source };
  });
  const existing = copies.map(({ path }) => path).filter((path) => disk.has(path) || args.unsaved!.includes(path));
  if (existing.length > 0 && !args.replace) return { copied: [], existing };
  for (const { path, source } of copies) disk.set(path, source);
  return { copied: copies.map(({ path }) => path), existing: [] };
}

function openedStore() {
  const store = createStudioStore();
  loadProjectIntoStore(store, createProjectFromTemplate('3d-arena', 'Copies'));
  disk.clear();
  for (const { path, content } of Object.values(store.project.files)) disk.set(path, content);
  disk.set(store.project.scene!.path, 'scene');
  return store;
}

describe('copyIntoProject', () => {
  beforeEach(() => {
    const invoke = async (...call: Parameters<typeof runCommand>) => runCommand(...call);
    vi.stubGlobal('window', { navigator: { language: 'en' }, __TAURI_INTERNALS__: { invoke } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows copied files, and opens the text files among them without unsaved edits', async () => {
    const store = openedStore();
    const result = await copyIntoProject(store, ['/desk/a.png', '/desk/bot.ts'], 'art', false);
    expect(result).toEqual({ kind: 'copied', paths: ['art/a.png', 'art/bot.ts'] });
    expect(store.project.files['art/bot.ts']).toEqual({ path: 'art/bot.ts', kind: 'ts', content: '/desk/bot.ts' });
    expect(listOtherFiles(store.project, projectFolder.files)).toEqual(['art/a.png']);
    expect(store.dirtyFiles).toEqual([]);
    expect(filesToDelete(store, 'art', true)).toEqual(['art/bot.ts', 'art/a.png']);
  });

  it('asks before it replaces a file, and then shows the new text', async () => {
    const store = openedStore();
    await copyIntoProject(store, ['/desk/bot.ts'], 'art', false);
    expect(await copyIntoProject(store, ['/other/bot.ts'], 'art', false)).toEqual({ kind: 'exists', paths: ['art/bot.ts'] });
    expect(store.project.files['art/bot.ts']!.content).toBe('/desk/bot.ts');
    await copyIntoProject(store, ['/other/bot.ts'], 'art', true);
    expect(store.project.files['art/bot.ts']!.content).toBe('/other/bot.ts');
    expect(store.dirtyFiles).toEqual([]);
  });

  it('does not offer to replace the settings, the open scene or unsaved edits', async () => {
    const store = openedStore();
    const scenePath = store.project.scene!.path;
    const [folder, sceneName] = [scenePath.slice(0, scenePath.lastIndexOf('/')), scenePath.slice(scenePath.lastIndexOf('/') + 1)];
    expect(await copyIntoProject(store, ['/desk/periberri.yaml'], '', false)).toMatchObject({ kind: 'refused' });
    expect(await copyIntoProject(store, [`/desk/${sceneName}`], folder, false)).toMatchObject({ kind: 'refused' });

    await copyIntoProject(store, ['/desk/bot.ts'], 'art', false);
    updateTextFile(store, 'art/bot.ts', 'mine');
    expect(await copyIntoProject(store, ['/other/bot.ts'], 'art', false)).toMatchObject({ kind: 'refused' });
    expect(store.project.files['art/bot.ts']!.content).toBe('mine');
  });

  it('forgets the files of the project that was open before', async () => {
    const store = openedStore();
    disk.set('a.png', '');
    await refreshProjectFolder(store);
    expect(listOtherFiles(store.project, projectFolder.files)).toEqual(['a.png']);
    loadProjectIntoStore(store, createProjectFromTemplate('blank', 'Next'));
    const refreshed = refreshProjectFolder(store);
    expect(listOtherFiles(store.project, projectFolder.files)).toEqual([]);
    await refreshed;
  });
});

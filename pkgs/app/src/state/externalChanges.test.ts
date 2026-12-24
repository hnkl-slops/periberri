import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as TauriBridge from '../bridge/tauriBridge.ts';
import { buildProjectFromEntries } from '../data/studioProject.ts';
import { resolveExternalConflict, takeExternalChanges } from './externalChanges.ts';
import { deleteProjectEntry, renameProjectEntry } from './projectFiles.ts';
import { addSceneEntity, undoSceneEdit } from './sceneEditing.ts';
import {
  createLevelSketchDocument,
  createStudioStore,
  loadProjectIntoStore,
  openNewProjectFromTemplate,
  saveAllDirtyFiles,
  updateTextFile,
  type StudioState,
} from './studioStore.ts';

/** The project folder, which the test changes as another program and the bridge as Studio. */
const disk = vi.hoisted(() => ({
  files: new Map<string, string>(),
  unreadable: [] as string[],
  assets: {} as Record<string, string>,
}));

vi.mock('../bridge/tauriBridge.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof TauriBridge>()),
  readProjectDisk: async () => ({
    files: [...disk.files]
      .filter(([path]) => !disk.unreadable.includes(path))
      .map(([path, content]) => ({ path, content })),
    unreadable: [...disk.unreadable],
    assets: { ...disk.assets },
  }),
  atomicSaveProjectFile: async (_root: string, path: string, content: string, expected: string | undefined) => {
    const found = disk.files.get(path);
    if (found !== expected && found !== content) {
      return { ok: false, bytesWritten: 0, via: 'tauri-fs', error: 'conflict', conflict: found === undefined ? 'deleted' : 'changed' };
    }
    disk.files.set(path, content);
    return { ok: true, bytesWritten: content.length, via: 'tauri-fs' };
  },
  renameProjectPathInStorage: async (_root: string, from: string, to: string) => {
    for (const [path, content] of [...disk.files]) {
      if (path !== from && !path.startsWith(`${from}/`)) continue;
      disk.files.delete(path);
      disk.files.set(to + path.slice(from.length), content);
    }
    return null;
  },
  materializeProjectOnDisk: async (rootPath: string, files: { path: string; content: string }[]) => {
    disk.files = new Map(files.map(({ path, content }) => [path, content]));
    return { ok: true, rootPath, via: 'tauri-fs' };
  },
  deleteProjectFileInStorage: async (_root: string, path: string) => {
    disk.files.delete(path);
    return null;
  },
}));

const SCENE = 'content/main/scenes/main.scene.yaml';
const SCRIPT = 'src/main.ts';
const PBTALK = 'scenarios/main.pbtalk';
const MANIFEST = [
  'name: Watched',
  `entryScene: ${SCENE}`,
  `entryScript: ${SCRIPT}`,
  'pipeline:',
  '  sfx:',
  '    run: tools/sfx.ts',
  '    outputs: [content/main/assets/audio/sfx, data/generated.json]',
  '',
].join('\n');
/** No entity has an id, as in a scene written by hand. */
const sceneText = (...names: string[]) =>
  ['# Written by hand', 'id: main', 'entities:', ...names.map((name) => `  - name: ${name}`), ''].join('\n');

function openStore(): StudioState {
  disk.unreadable = [];
  disk.assets = { 'content/main/assets/images/hero.png': '1', 'content/main/assets/audio/sfx/hit.wav': '1' };
  disk.files = new Map([
    ['periberri.yaml', MANIFEST],
    [SCENE, sceneText('Door', 'Lamp')],
    [SCRIPT, 'export {};\n'],
    [PBTALK, '@scene main\n\nHello. #id:t_001\n'],
  ]);
  const store = createStudioStore();
  const entries = [...disk.files].map(([path, content]) => ({ path, content }));
  loadProjectIntoStore(store, buildProjectFromEntries('/watched', entries, true));
  return store;
}

const entityNames = (store: StudioState) => store.project.scene?.definition.entities.map(({ name }) => name);

let store: StudioState;
let restarts: number;
/** How often the preview was started again since the project opened. */
const countRestarts = () => store.hotReloadNonce - restarts;

beforeEach(async () => {
  store = openStore();
  await takeExternalChanges(store);
  restarts = store.hotReloadNonce;
});

describe('files without unsaved edits', () => {
  it('are read again, added and removed at once, with one restart of the preview', async () => {
    store.openScriptPaths = [SCRIPT, PBTALK];
    disk.files.set(SCRIPT, 'export const changed = 1;\n');
    disk.files.set('src/added.ts', 'export {};\n');
    disk.files.delete(PBTALK);
    disk.files.set('scenarios/renamed.pbtalk', '@scene main\n\nNo line id.\n');
    expect(await takeExternalChanges(store)).toEqual([]);

    const { files } = store.project;
    expect(files[SCRIPT]!.content).toBe('export const changed = 1;\n');
    expect(files['src/added.ts']).toMatchObject({ kind: 'ts' });
    expect(files[PBTALK]).toBeUndefined();
    expect(store.openScriptPaths).toEqual([SCRIPT]);
    expect(store.lspDiagnostics[PBTALK]).toBeUndefined();
    expect(store.lspDiagnostics['scenarios/renamed.pbtalk']!.map(({ code }) => code)).toContain('missing-line-id');
    expect(store.dirtyFiles).toEqual([]);
    expect(countRestarts()).toBe(1);
  });

  it('update the settings when periberri.yaml changed', async () => {
    disk.files.set('periberri.yaml', MANIFEST.replace('Watched', 'Renamed'));
    await takeExternalChanges(store);
    expect(store.project.manifest.name).toBe('Renamed');
  });

  it('put a new scene into the open one, which stays saved and keeps the selection', async () => {
    const [door] = store.project.scene!.definition.entities;
    store.selectedTreeIds = [door!.id!];
    disk.files.set(SCENE, sceneText('Sky', 'Door'));
    await takeExternalChanges(store);

    expect(entityNames(store)).toEqual(['Sky', 'Door']);
    expect(store.project.scene!.definition.entities[1]!.id).toBe(door!.id);
    expect(store.selectedTreeIds).toEqual([door!.id]);
    expect(store.dirtyFiles).toEqual([]);
    expect(undoSceneEdit(store)).toBe(false);

    addSceneEntity(store);
    expect(store.dirtyFiles).toEqual([SCENE]);
    undoSceneEdit(store);
    expect(store.dirtyFiles).toEqual([]);
  });

  it('open the scene again after its file was renamed, and when periberri.yaml names another', async () => {
    disk.files.set('content/main/scenes/first.scene.yaml', disk.files.get(SCENE)!);
    disk.files.delete(SCENE);
    disk.files.set('periberri.yaml', MANIFEST.replace(SCENE, 'content/main/scenes/first.scene.yaml'));
    await takeExternalChanges(store);
    expect(store.project.scene?.path).toBe('content/main/scenes/first.scene.yaml');
    expect(store.project.files['content/main/scenes/first.scene.yaml']).toBeUndefined();

    disk.files.set('content/main/scenes/second.scene.yaml', sceneText('Second').replace('id: main', 'id: second'));
    disk.files.set('periberri.yaml', MANIFEST.replace(SCENE, 'content/main/scenes/second.scene.yaml'));
    await takeExternalChanges(store);
    expect(entityNames(store)).toEqual(['Second']);
    expect(store.project.files['content/main/scenes/first.scene.yaml']!.content).toBe(sceneText('Door', 'Lamp'));
    expect(store.dirtyFiles).toEqual([]);
  });
});

describe('files that cannot be used', () => {
  it('leave the open scene in place until they are whole again', async () => {
    disk.files.set(SCENE, 'entities: [');
    expect(await takeExternalChanges(store)).toHaveLength(1);
    expect(await takeExternalChanges(store)).toEqual([]);
    expect(entityNames(store)).toEqual(['Door', 'Lamp']);
    expect(store.dirtyFiles).toEqual([]);
    expect(countRestarts()).toBe(0);

    disk.files.set(SCENE, sceneText('Whole'));
    await takeExternalChanges(store);
    expect(entityNames(store)).toEqual(['Whole']);
  });

  it('are not overwritten by an edit that Studio saves later', async () => {
    disk.files.set(SCENE, 'entities: [');
    await takeExternalChanges(store);
    addSceneEntity(store);
    expect(await saveAllDirtyFiles(store)).toMatchObject({ saved: 0, conflicts: 1 });
    expect(await resolveExternalConflict(store, SCENE, 'disk')).toHaveLength(1);
    expect(disk.files.get(SCENE)).toBe('entities: [');
    expect(store.externalConflicts).toEqual([{ path: SCENE, kind: 'changed' }]);
    expect(entityNames(store)).toHaveLength(3);
  });

  it.each(['', 'name: [', undefined])('keep the settings of periberri.yaml when it holds %j', async (text) => {
    if (text === undefined) disk.files.delete('periberri.yaml');
    else disk.files.set('periberri.yaml', text);
    expect(await takeExternalChanges(store)).toHaveLength(1);
    expect(store.project.manifest.name).toBe('Watched');
    expect(store.project.files['periberri.yaml']).toBeDefined();
    expect(countRestarts()).toBe(0);
  });

  it('are not taken for deleted while they cannot be read', async () => {
    disk.unreadable = [PBTALK];
    await takeExternalChanges(store);
    expect(store.project.files[PBTALK]).toBeDefined();
  });
});

describe('files with unsaved edits', () => {
  beforeEach(() => updateTextFile(store, SCRIPT, 'mine'));

  it('wait for the user, and a save leaves them alone', async () => {
    updateTextFile(store, PBTALK, 'saved');
    disk.files.set(SCRIPT, 'theirs');
    await takeExternalChanges(store);
    expect(store.externalConflicts).toEqual([{ path: SCRIPT, kind: 'changed' }]);
    expect(store.project.files[SCRIPT]!.content).toBe('mine');

    expect(await saveAllDirtyFiles(store)).toMatchObject({ saved: 1, conflicts: 1 });
    expect(store.askingAboutConflicts).toBe(true);
    expect(disk.files.get(SCRIPT)).toBe('theirs');
    expect(store.dirtyFiles).toEqual([SCRIPT]);
  });

  it('are not saved over a change that Studio has not been told of yet', async () => {
    disk.files.set(SCRIPT, 'theirs');
    expect(await saveAllDirtyFiles(store)).toMatchObject({ saved: 0, conflicts: 1 });
    expect(disk.files.get(SCRIPT)).toBe('theirs');
    expect(store.externalConflicts).toEqual([{ path: SCRIPT, kind: 'changed' }]);
  });

  it('take the version on disk when the user chooses it', async () => {
    disk.files.set(SCRIPT, 'theirs');
    await takeExternalChanges(store);
    await resolveExternalConflict(store, SCRIPT, 'disk');
    expect(store.project.files[SCRIPT]!.content).toBe('theirs');
    expect(store.dirtyFiles).toEqual([]);
    expect(store.externalConflicts).toEqual([]);
  });

  it('are saved over the version on disk when the user keeps them, until it changes again', async () => {
    disk.files.set(SCRIPT, 'theirs');
    await takeExternalChanges(store);
    await resolveExternalConflict(store, SCRIPT, 'mine');
    await takeExternalChanges(store);
    expect(store.externalConflicts).toEqual([]);

    disk.files.set(SCRIPT, 'theirs again');
    expect(await saveAllDirtyFiles(store)).toMatchObject({ conflicts: 1 });
    await resolveExternalConflict(store, SCRIPT, 'mine');
    expect(await saveAllDirtyFiles(store)).toMatchObject({ saved: 1, conflicts: 0 });
    expect(disk.files.get(SCRIPT)).toBe('mine');
  });

  it('ask the same about a file that was deleted', async () => {
    disk.files.delete(SCRIPT);
    await takeExternalChanges(store);
    expect(store.externalConflicts).toEqual([{ path: SCRIPT, kind: 'deleted' }]);
    await resolveExternalConflict(store, SCRIPT, 'mine');
    await saveAllDirtyFiles(store);
    expect(disk.files.get(SCRIPT)).toBe('mine');

    updateTextFile(store, SCRIPT, 'mine again');
    disk.files.delete(SCRIPT);
    await resolveExternalConflict(store, SCRIPT, 'disk');
    expect(store.project.files[SCRIPT]).toBeUndefined();
    expect(store.dirtyFiles).toEqual([]);
  });

  it('have no conflict when both hold the same, or the disk went back', async () => {
    disk.files.set(SCRIPT, 'theirs');
    await takeExternalChanges(store);
    disk.files.set(SCRIPT, 'export {};\n');
    await takeExternalChanges(store);
    expect(store.externalConflicts).toEqual([]);
    expect(store.dirtyFiles).toEqual([SCRIPT]);

    disk.files.set(SCRIPT, 'mine');
    await takeExternalChanges(store);
    expect(store.externalConflicts).toEqual([]);
    expect(store.dirtyFiles).toEqual([]);
  });

  it('keep the scene unsaved after undo when the user kept it over another version', async () => {
    addSceneEntity(store);
    disk.files.set(SCENE, sceneText('Theirs'));
    await takeExternalChanges(store);
    await resolveExternalConflict(store, SCENE, 'mine');
    undoSceneEdit(store);
    expect(store.dirtyFiles).toContain(SCENE);
    await saveAllDirtyFiles(store);
    expect(disk.files.get(SCENE)).toContain('Door');
  });
});

describe("Studio's own work on the folder", () => {
  it('is no change from outside when it makes a project from a template', async () => {
    await openNewProjectFromTemplate(store, '3d-arena', 'New');
    const nonce = store.hotReloadNonce;
    await takeExternalChanges(store);
    expect(store.hotReloadNonce).toBe(nonce);
    addSceneEntity(store);
    expect(await saveAllDirtyFiles(store)).toMatchObject({ saved: 1, conflicts: 0 });
  });

  it('is no change from outside', async () => {
    updateTextFile(store, SCRIPT, 'saved');
    addSceneEntity(store);
    createLevelSketchDocument(store);
    await saveAllDirtyFiles(store);
    updateTextFile(store, PBTALK, 'unsaved');
    await renameProjectEntry(store, 'scenarios', 'story', true);
    updateTextFile(store, 'story/main.pbtalk', 'unsaved again');
    await deleteProjectEntry(store, SCRIPT.replace('main', 'none'), false);
    const nonce = store.hotReloadNonce;
    const logs = store.logs.length;

    expect(await takeExternalChanges(store)).toEqual([]);
    expect(store.dirtyFiles).toEqual(['story/main.pbtalk']);
    expect(store.externalConflicts).toEqual([]);
    expect(store.hotReloadNonce).toBe(nonce);
    expect(store.logs).toHaveLength(logs);
  });

  it('keeps edits unsaved that are made while a save runs', async () => {
    updateTextFile(store, SCRIPT, 'one');
    const saving = saveAllDirtyFiles(store);
    await Promise.resolve();
    updateTextFile(store, SCRIPT, 'two');
    updateTextFile(store, PBTALK, 'typed meanwhile');
    await saving;
    expect(disk.files.get(SCRIPT)).toBe('one');
    expect(store.dirtyFiles.toSorted()).toEqual([PBTALK, SCRIPT].toSorted());
  });

  it('starts no preview for what the pipeline of a preview wrote, and does not call it an outside change', async () => {
    disk.assets = { ...disk.assets, 'content/main/assets/audio/sfx/hit.wav': '2', 'content/main/assets/audio/sfx/new.wav': '1' };
    disk.files.set('periberri.lock.yaml', 'sfx: {}\n');
    disk.files.set('data/generated.json', '{}');
    await takeExternalChanges(store);
    expect(store.project.files['data/generated.json']!.content).toBe('{}');
    expect(countRestarts()).toBe(0);
    expect(store.logs.filter(({ message }) => message.includes('outside Studio'))).toEqual([]);
  });
});

it('starts the preview again when an asset changes, is added or is removed', async () => {
  disk.assets = { ...disk.assets, 'content/main/assets/images/hero.png': '2' };
  await takeExternalChanges(store);
  disk.assets = { ...disk.assets, 'content/main/assets/images/new.png': '1' };
  await takeExternalChanges(store);
  disk.assets = {};
  await takeExternalChanges(store);
  expect(countRestarts()).toBe(3);
});

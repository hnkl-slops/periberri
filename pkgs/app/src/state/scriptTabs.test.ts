import { describe, expect, it } from 'vitest';
import { scriptTabLabel } from '../components/ScriptTabs.tsx';
import { createFixtureProject } from '../data/studioProject.fixture.ts';
import { deleteProjectEntry, renameProjectEntry } from './projectFiles.ts';
import {
  closeEditorLayersAbove,
  closeScriptTab,
  createStudioStore,
  loadProjectIntoStore,
  openEditorLayer,
  showScriptFile,
  type StudioState,
} from './studioStore.ts';

const ENTRY = 'src/main.ts';
const HELPER = 'src/helper.ts';
const HUD = 'src/ui/Hud.tsx';
const fileLayer = (path: string) => ({ kind: 'file' as const, path, line: 1, column: 1 });

function pathsOfLayers(store: StudioState): string[] {
  return store.editorLayers.flatMap((layer) => (layer.kind === 'file' ? [layer.path] : []));
}

function createStoreWithTabs(): StudioState {
  const store = createStudioStore();
  loadProjectIntoStore(store, createFixtureProject());
  showScriptFile(store, HELPER);
  showScriptFile(store, HUD);
  return store;
}

describe('tabs of the script editor', () => {
  it('opens each file in one tab', () => {
    const store = createStoreWithTabs();
    showScriptFile(store, ENTRY);
    expect(store.openScriptPaths).toEqual([ENTRY, HELPER, HUD]);
    expect(store.activeScriptPath).toBe(ENTRY);
  });

  it('shows the neighbour of a closed tab and keeps the last tab', () => {
    const store = createStoreWithTabs();
    closeScriptTab(store, HUD);
    expect(store.activeScriptPath).toBe(HELPER);
    closeScriptTab(store, ENTRY);
    closeScriptTab(store, HELPER);
    expect(store.openScriptPaths).toEqual([HELPER]);
  });

  it('follows a renamed file and drops a deleted one', async () => {
    const store = createStoreWithTabs();
    openEditorLayer(store, fileLayer(HELPER), null);
    expect(await renameProjectEntry(store, HELPER, 'src/tools.ts', false)).toBeNull();
    expect(store.openScriptPaths).toEqual([ENTRY, 'src/tools.ts', HUD]);
    expect(pathsOfLayers(store)).toEqual(['src/tools.ts']);

    expect(await deleteProjectEntry(store, HUD, false)).toBeNull();
    expect(store.openScriptPaths).toEqual([ENTRY, 'src/tools.ts']);
    expect(store.activeScriptPath).toBe(ENTRY);
  });

  it('adds the folder to the names of files that share one', () => {
    expect(scriptTabLabel('a/index.ts', ['a/index.ts', 'b/index.ts'])).toBe('a/index.ts');
    expect(scriptTabLabel('a/index.ts', ['a/index.ts', 'b/main.ts'])).toBe('index.ts');
  });
});

describe('files stacked over the script editor', () => {
  it('goes back to a layer, and closes them all when another tab opens', () => {
    const store = createStoreWithTabs();
    openEditorLayer(store, fileLayer(HELPER), null);
    const first = store.editorLayers[0]!.id;
    openEditorLayer(store, fileLayer(ENTRY), first);
    closeEditorLayersAbove(store, first);
    expect(pathsOfLayers(store)).toEqual([HELPER]);

    showScriptFile(store, ENTRY);
    expect(store.editorLayers).toEqual([]);
  });
});

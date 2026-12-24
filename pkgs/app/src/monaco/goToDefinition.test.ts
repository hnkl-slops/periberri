import type { Monaco } from '@monaco-editor/react';
import type * as MonacoEditor from 'monaco-editor';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFixtureProject } from '../data/studioProject.fixture.ts';
import { addProjectTextFile } from '../state/projectFiles.ts';
import { loadProjectIntoStore, studioStore } from '../state/studioStore.ts';
import { registerGoToDefinition, rememberEditorLayer } from './goToDefinition.ts';
import { toProjectFileUri } from './setupMonacoTypeScript.ts';

const PBTALK_PATH = 'content/main/scenarios/first.pbtalk';
const OTHER_PBTALK_PATH = 'content/main/scenarios/other.pbtalk';

function createUri(uri: string): MonacoEditor.Uri {
  return { path: new URL(uri).pathname, toString: () => uri } as MonacoEditor.Uri;
}

/** Registers on a stand-in for Monaco, which needs a browser, and returns what was registered. */
function captureRegistrations() {
  let provider!: MonacoEditor.languages.DefinitionProvider;
  let opener!: MonacoEditor.editor.ICodeEditorOpener;
  registerGoToDefinition({
    KeyMod: {},
    KeyCode: {},
    Uri: { parse: createUri },
    Range: class {
      constructor(
        readonly startLineNumber: number,
        readonly startColumn: number,
      ) {}
    },
    languages: {
      registerDefinitionProvider(_language: string, registered: typeof provider) {
        provider = registered;
      },
    },
    editor: {
      addKeybindingRule() {},
      registerEditorOpener(registered: typeof opener) {
        opener = registered;
      },
    },
  } as unknown as Monaco);
  return { provider, opener };
}

function createEditor(path: string): MonacoEditor.editor.ICodeEditor {
  return { getModel: () => ({ uri: createUri(toProjectFileUri(path)) }) } as MonacoEditor.editor.ICodeEditor;
}

describe('go to definition in the script editor', () => {
  beforeEach(() => {
    loadProjectIntoStore(studioStore, createFixtureProject());
    studioStore.activeScriptPath = PBTALK_PATH;
  });

  afterEach(() => vi.unstubAllGlobals());

  it('points at the file that defines the scene', async () => {
    addProjectTextFile(studioStore, OTHER_PBTALK_PATH, '@scene elsewhere\n');
    const { provider } = captureRegistrations();
    const model = {
      uri: createUri(toProjectFileUri(PBTALK_PATH)),
      getValue: () => '@scene first\n\n@goto elsewhere\n',
    } as MonacoEditor.editor.ITextModel;

    const location = (await provider.provideDefinition(
      model,
      { lineNumber: 3, column: 9 } as MonacoEditor.Position,
      {} as MonacoEditor.CancellationToken,
    )) as MonacoEditor.languages.Location;

    expect(location.uri.toString()).toBe(toProjectFileUri(OTHER_PBTALK_PATH));
    expect(location.range).toMatchObject({ startLineNumber: 1, startColumn: 8 });
  });

  it('still goes to the code that writes a name when the assets cannot be listed', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    addProjectTextFile(studioStore, 'src/faces.ts', "export const FACES = {\n  hanako: ['wink'],\n};\n");
    const { provider } = captureRegistrations();
    const model = {
      uri: createUri(toProjectFileUri(PBTALK_PATH)),
      getValue: () => '@scene first\n\n@face hanako, wink\n',
    } as MonacoEditor.editor.ITextModel;

    const location = (await provider.provideDefinition(
      model,
      { lineNumber: 3, column: 16 } as MonacoEditor.Position,
      {} as MonacoEditor.CancellationToken,
    )) as MonacoEditor.languages.Location;

    expect(location.uri.toString()).toBe(toProjectFileUri('src/faces.ts'));
    expect(location.range).toMatchObject({ startLineNumber: 2, startColumn: 13 });
  });

  it('stacks each file over the editor the jump started in', () => {
    studioStore.activeMode = 'script';
    const { opener } = captureRegistrations();
    const jump = (from: MonacoEditor.editor.ICodeEditor, to: string, lineNumber: number) => {
      void opener.openCodeEditor(from, createUri(toProjectFileUri(to)), { lineNumber, column: 5 });
      return studioStore.editorLayers.map((layer) => layer.kind === 'file' && [layer.path, layer.line]);
    };
    const tabEditor = createEditor(PBTALK_PATH);

    expect(jump(tabEditor, 'src/main.ts', 3)).toEqual([['src/main.ts', 3]]);
    expect(studioStore.activeScriptPath).toBe(PBTALK_PATH);

    const layerEditor = createEditor('src/main.ts');
    rememberEditorLayer(layerEditor, studioStore.editorLayers[0]!.id);
    expect(jump(layerEditor, 'src/helper.ts', 1)).toEqual([['src/main.ts', 3], ['src/helper.ts', 1]]);
    expect(jump(layerEditor, 'src/ui/Hud.tsx', 2)).toEqual([['src/main.ts', 3], ['src/ui/Hud.tsx', 2]]);
    expect(jump(tabEditor, 'src/helper.ts', 4)).toEqual([['src/helper.ts', 4]]);
  });

  it('moves to the Scripts tab first when the jump started in the preview of a file', () => {
    studioStore.activeMode = 'workspace';
    studioStore.activeScriptPath = 'src/helper.ts';
    const { opener } = captureRegistrations();
    const preview = Object.assign(createEditor(PBTALK_PATH), { getPosition: () => ({ lineNumber: 3, column: 16 }) });
    void opener.openCodeEditor(preview, createUri(toProjectFileUri('src/main.ts')), { lineNumber: 2, column: 1 });
    expect(studioStore.activeMode).toBe('script');
    expect(studioStore.activeScriptPath).toBe(PBTALK_PATH);
    expect(studioStore.editorJumpRequest).toMatchObject({ path: PBTALK_PATH, line: 3, column: 16 });
    expect(studioStore.editorLayers).toMatchObject([{ kind: 'file', path: 'src/main.ts', line: 2 }]);
  });

  it('leaves jumps inside the open file and into the engine to Monaco', () => {
    const { opener } = captureRegistrations();
    const editor = createEditor(PBTALK_PATH);
    void opener.openCodeEditor(editor, createUri(toProjectFileUri(PBTALK_PATH)), { lineNumber: 1, column: 1 });
    void opener.openCodeEditor(editor, createUri('file:///pkgs/core/src/index.ts'));
    expect(studioStore.editorLayers).toEqual([]);
  });
});

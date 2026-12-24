import type { Monaco } from '@monaco-editor/react';
import type * as MonacoEditor from 'monaco-editor';
import type { GameNameReference, Location } from '@periberri/dialogue/lsp';
import { listProjectAssets } from '../bridge/tauriBridge.ts';
import { findNameTargets, getNameIndex, type NameTargets } from '../feats/symbol-indexing/index.ts';
import { openEditorLayer, openFileInScriptEditor, studioStore } from '../state/studioStore.ts';
import { toProjectFileUri, toProjectPath } from './setupMonacoTypeScript.ts';

const registeredMonacos = new WeakSet<object>();
const layerIdOfEditor = new WeakMap<MonacoEditor.editor.ICodeEditor, number>();

/** Tells which layer `editor` shows, so that a jump out of it is stacked on that layer. */
export function rememberEditorLayer(editor: MonacoEditor.editor.ICodeEditor, layerId: number): void {
  layerIdOfEditor.set(editor, layerId);
}

/** Makes "go to definition" work in `.pbtalk` files, and lets it stack other files of the project over the editor. */
export function registerGoToDefinition(monaco: Monaco): void {
  if (registeredMonacos.has(monaco)) return;
  registeredMonacos.add(monaco);

  monaco.languages.registerDefinitionProvider('periberri-pbtalk', {
    async provideDefinition(model, position) {
      const path = toProjectPath(model.uri);
      studioStore.lspService.updateDocument(path, model.getValue());
      const cursor = { line: position.lineNumber - 1, character: position.column - 1 };
      const location = studioStore.lspService.getDefinition(path, cursor);
      if (location) return toMonacoLocation(monaco, location);
      const name = studioStore.lspService.getGameNameAt(path, cursor);
      return name && locateNameTargets(monaco, name);
    },
  });

  // Monaco gives ⌘F12 to "go to implementation", which `.pbtalk` does not have.
  monaco.editor.addKeybindingRule({
    keybinding: monaco.KeyMod.CtrlCmd | monaco.KeyCode.F12,
    command: 'editor.action.revealDefinition',
    when: "editorTextFocus && editorLangId == 'periberri-pbtalk'",
  });

  // Monaco on its own only moves inside the model that the editor shows.
  monaco.editor.registerEditorOpener({
    openCodeEditor(source, resource, target) {
      if (source.getModel()?.uri.toString() === resource.toString()) return false;
      const fromLayerId = layerIdOfEditor.get(source) ?? null;
      const targets = nameTargetsByUri.get(resource.toString());
      if (targets) {
        showSourceInScripts(source);
        openEditorLayer(studioStore, { kind: 'name', name: toProjectPath(resource), targets }, fromLayerId);
        return false;
      }
      const path = toProjectPath(resource);
      // The engine's sources have URIs too, but Studio has no file to open for them.
      if (!studioStore.project.files[path]) return false;
      showSourceInScripts(source);
      const at = target ? toLineAndColumn(target) : { line: 1, column: 1 };
      openEditorLayer(studioStore, { kind: 'file', path, ...at }, fromLayerId);
      // Monaco takes `true` to mean that `source` shows the target now, and would flash the target's lines in it.
      return false;
    },
  });
}

/** Moves to the Scripts tab, where the layers are, when `source` is an editor of another tab. */
function showSourceInScripts(source: MonacoEditor.editor.ICodeEditor): void {
  const model = source.getModel();
  if (studioStore.activeMode === 'script' || !model) return;
  const position = source.getPosition();
  openFileInScriptEditor(studioStore, toProjectPath(model.uri), position ? { line: position.lineNumber, column: position.column } : undefined);
}

/** What the names looked up so far stand for, by the URI that `locateNameTargets` gave them. */
const nameTargetsByUri = new Map<string, NameTargets>();

/**
 * Where to go for a name that the game gives a meaning to, or `null` when the project has nothing for it. Pictures and
 * sounds have no text to go to, so the answer is a page of its own, whose text Monaco shows while ⌘ is held.
 */
async function locateNameTargets(
  monaco: Monaco,
  reference: GameNameReference,
): Promise<MonacoEditor.languages.Location | null> {
  const { project } = studioStore;
  const targets = findNameTargets(project, getNameIndex(studioStore), await listProjectAssets(project.rootPath), reference);
  const [place] = targets.places;
  if (targets.assets.length === 0) {
    if (!place) return null;
    if (targets.places.length === 1 && place.kind === 'line') {
      const { path, line: lineNumber, column } = place;
      return { uri: monaco.Uri.parse(toProjectFileUri(path)), range: new monaco.Range(lineNumber, column, lineNumber, column) };
    }
  }

  const uri = monaco.Uri.from({ scheme: 'periberri-name', path: `/${reference.name}`, query: reference.actor ?? '' });
  nameTargetsByUri.set(uri.toString(), targets);
  const summary = [...targets.assets, ...targets.places].map(({ path }) => path);
  const text = [...new Set(summary)].join('\n');
  const model = monaco.editor.getModel(uri) ?? monaco.editor.createModel('', 'plaintext', uri);
  model.setValue(text);
  return { uri, range: model.getFullModelRange() };
}

function toMonacoLocation(monaco: Monaco, { uri, range }: Location): MonacoEditor.languages.Location {
  return {
    uri: monaco.Uri.parse(toProjectFileUri(uri)),
    range: {
      startLineNumber: range.start.line + 1,
      startColumn: range.start.character + 1,
      endLineNumber: range.end.line + 1,
      endColumn: range.end.character + 1,
    },
  };
}

function toLineAndColumn(target: MonacoEditor.IRange | MonacoEditor.IPosition): { line: number; column: number } {
  return 'lineNumber' in target
    ? { line: target.lineNumber, column: target.column }
    : { line: target.startLineNumber, column: target.startColumn };
}

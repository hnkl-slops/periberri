import type { Monaco } from '@monaco-editor/react';
import { DiagnosticSeverity } from '@periberri/dialogue/lsp';
import { useCallback, useEffect, useRef } from 'react';
import { useSnapshot } from 'valtio';
import type { YamlContext } from '../data/yamlSchemas.ts';
import { addToRuntimeVocabulary, getProjectMetadata, listCallableProcedures } from '../feats/symbol-indexing/index.ts';
import { projectFolder } from '../state/projectFolder.ts';
import { readTranslations, studioStore } from '../state/studioStore.ts';
import { refreshTextTags } from '../state/textTags.ts';
import { setDialogueScenes, syncProjectFilesToMonaco, toProjectFileUri } from './setupMonacoTypeScript.ts';
import { updateYamlLanguage } from './yamlLanguage.ts';

/** How long the files must stay unchanged before the names in them are read again, since every script is read for that. */
const NAMES_DELAY_MS = 300;

/** Shows the problems of every `.pbtalk` file, since any of them may be open in some editor. */
function showDiagnostics(monaco: Monaco): void {
  for (const [path, diagnostics] of Object.entries(studioStore.lspDiagnostics)) {
    const model = monaco.editor.getModel(monaco.Uri.parse(toProjectFileUri(path)));
    if (!model) continue;
    monaco.editor.setModelMarkers(
      model,
      'periberri-lsp',
      diagnostics.map((d) => ({
        startLineNumber: d.range.start.line + 1,
        startColumn: d.range.start.character + 1,
        endLineNumber: d.range.end.line + 1,
        endColumn: Math.max(d.range.end.character + 1, d.range.start.character + 2),
        message: d.message,
        severity: d.severity === DiagnosticSeverity.Error ? monaco.MarkerSeverity.Error : monaco.MarkerSeverity.Warning,
      })),
    );
  }
}

function readYamlContext(): YamlContext {
  const { project, previewUi, runtimeVocabulary } = studioStore;
  const { files, scene, levelSketch, manifest } = project;
  const symbols = getProjectMetadata(studioStore);
  const open = [scene, levelSketch].flatMap((document) => (document ? [document.path] : []));
  return {
    paths: new Set([...Object.keys(files), ...open, ...projectFolder.files]),
    hasAssets: projectFolder.files.length > 0,
    vocabulary: addToRuntimeVocabulary(symbols.vocabulary, runtimeVocabulary),
    isVocabularyComplete: runtimeVocabulary.length > 0,
    ui: previewUi,
    prefabs: symbols.prefabs,
    uiComponents: symbols.uiComponents,
    messages: new Map(manifest.locales.map((locale) => [locale, new Set(readTranslations(files, locale).keys())])),
    procedures: listCallableProcedures(studioStore, symbols),
    locales: manifest.locales,
  };
}

/** Hands the names that the project defines to the editors. */
function showNames(monaco: Monaco): void {
  refreshTextTags(studioStore);
  updateYamlLanguage(monaco, readYamlContext);
  setDialogueScenes(monaco, getProjectMetadata(studioStore).dialogueScenes.map(({ name }) => name));
}

/**
 * Keeps the models of Monaco like the files of the project while a view with editors is shown. Returns the function
 * that the view calls with Monaco when its first editor is mounted.
 */
export function useProjectModels(): (monaco: Monaco) => void {
  const snap = useSnapshot(studioStore);
  const folder = useSnapshot(projectFolder);
  const monacoRef = useRef<Monaco | null>(null);

  useEffect(() => {
    if (!monacoRef.current) return;
    syncProjectFilesToMonaco(monacoRef.current, studioStore.project.files, studioStore.buildOutput?.assetsGenTs);
  }, [snap.project.files, snap.lastBuiltAt]);

  // Runs after the files are synced, so that a renamed file already has its new model.
  useEffect(() => {
    if (monacoRef.current) showDiagnostics(monacoRef.current);
  }, [snap.lspDiagnostics]);

  useEffect(() => {
    const timer = setTimeout(() => {
      if (monacoRef.current) showNames(monacoRef.current);
    }, NAMES_DELAY_MS);
    return () => clearTimeout(timer);
  }, [
    snap.project.files,
    snap.runtimeVocabulary,
    snap.runtimeProcedures,
    snap.previewUi,
    snap.language,
    folder.files,
    snap.activeScriptPath,
    snap.previewedFile,
    snap.editorLayers,
  ]);

  return useCallback((monaco) => {
    monacoRef.current = monaco;
    showDiagnostics(monaco);
    showNames(monaco);
  }, []);
}

import Editor, { type Monaco } from '@monaco-editor/react';
import type * as MonacoEditor from 'monaco-editor';
import { useSnapshot } from 'valtio';
import { registerGoToDefinition } from '../monaco/goToDefinition.ts';
import { ensureLocalMonacoLoader } from '../monaco/localMonacoLoader.ts';
import '../monaco/monaco.css';
import { registerPeriBerriLanguage } from '../monaco/periberriLanguage.ts';
import {
  monacoLanguageForFile,
  setupMonacoTypeScript,
  syncProjectFilesToMonaco,
  toProjectFileUri,
} from '../monaco/setupMonacoTypeScript.ts';
import { studioStore, updateTextFile } from '../state/studioStore.ts';

ensureLocalMonacoLoader();

export interface CodeEditorProps {
  path: string;
  onMount: (editor: MonacoEditor.editor.IStandaloneCodeEditor, monaco: Monaco) => void;
}

/** Edits one text file of the open project. Editors that show the same file share its text and its undo history. */
export function CodeEditor({ path, onMount }: CodeEditorProps) {
  const snap = useSnapshot(studioStore);
  const file = snap.project.files[path];

  return (
    <Editor
      path={file ? toProjectFileUri(file.path) : undefined}
      language={monacoLanguageForFile(file?.kind)}
      theme={snap.theme === 'dark' ? 'periberri-studio-dark' : 'periberri-studio-light'}
      value={file?.content ?? ''}
      keepCurrentModel
      beforeMount={(monaco) => {
        setupMonacoTypeScript(monaco);
        registerPeriBerriLanguage(monaco);
        registerGoToDefinition(monaco);
        syncProjectFilesToMonaco(monaco, studioStore.project.files, studioStore.buildOutput?.assetsGenTs);
      }}
      onMount={onMount}
      onChange={(content, { isFlush }) => {
        // Studio itself replaced the whole text, with what the project holds.
        if (isFlush) return;
        if (content !== undefined && file) updateTextFile(studioStore, file.path, content);
      }}
      options={{
        fontSize: 13,
        lineHeight: 20,
        minimap: { enabled: false },
        scrollBeyondLastLine: false,
        automaticLayout: true,
        tabSize: 2,
        wordWrap: 'on',
        quickSuggestions: true,
      }}
    />
  );
}

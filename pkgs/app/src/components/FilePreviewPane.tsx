import { FileCode2, Globe, X } from 'lucide-react';
import type * as MonacoEditor from 'monaco-editor';
import { useEffect, useRef } from 'react';
import { useSnapshot } from 'valtio';
import { useTranslation } from '../locales/index.ts';
import { closeOnEscape } from '../monaco/closeOnEscape.ts';
import { useProjectModels } from '../monaco/useProjectModels.ts';
import { openFileInScriptEditor, studioStore } from '../state/studioStore.ts';
import { listSceneFiles } from '../data/studioProject.ts';
import { switchScene } from '../state/sceneSwitching.ts';
import { Button } from './Button.tsx';
import { CodeEditor } from './CodeEditor.tsx';
import { IconButton } from './IconButton.tsx';
import { PanelHeader } from './Panel.tsx';
import { toast } from './Toast.tsx';

function closePreview(): void {
  studioStore.previewedFile = null;
}

/** Edits the file at `path` over the Inspector, without leaving the Scene tab. */
export function FilePreviewPane({ path }: { path: string }) {
  const t = useTranslation();
  const { selectedTreeIds, pickedElement } = useSnapshot(studioStore);
  const connectMonaco = useProjectModels();
  const editorRef = useRef<MonacoEditor.editor.IStandaloneCodeEditor | null>(null);

  // Whoever selects something in the scene wants to see it in the Inspector underneath.
  const selection = JSON.stringify([selectedTreeIds, pickedElement?.id]);
  const selectionRef = useRef(selection);
  useEffect(() => {
    if (selection !== selectionRef.current) closePreview();
  }, [selection]);

  const openInScripts = () => {
    const position = editorRef.current?.getPosition();
    openFileInScriptEditor(studioStore, path, position ? { line: position.lineNumber, column: position.column } : undefined);
    closePreview();
  };

  const openScene = () => {
    const problem = switchScene(studioStore, path);
    if (problem) toast({ variant: 'warning', title: t('outliner.sceneNotOpened'), description: problem });
  };

  return (
    <section
      aria-label={path}
      className="absolute inset-0 isolate flex flex-col bg-studio-canvas transition-transform duration-200 ease-out starting:translate-x-full motion-reduce:transition-none"
    >
      <PanelHeader
        title={<span title={path}>{path.split('/').at(-1)}</span>}
        actions={
          <>
            {listSceneFiles([path]).length > 0 && (
              <Button size="xs" variant="ghost" leftIcon={<Globe className="size-3" />} onClick={openScene}>
                {t('outliner.openScene')}
              </Button>
            )}
            <Button size="xs" variant="ghost" leftIcon={<FileCode2 className="size-3" />} onClick={openInScripts}>
              {t('script.openInScripts')}
            </Button>
            <IconButton size="xs" label={t('script.closeLayer')} onClick={closePreview}>
              <X />
            </IconButton>
          </>
        }
      />
      <div className="min-h-0 flex-1">
        <CodeEditor
          path={path}
          onMount={(editor, monaco) => {
            editorRef.current = editor;
            connectMonaco(monaco);
            closeOnEscape(editor, monaco, t('script.closeLayer'), closePreview);
          }}
        />
      </div>
    </section>
  );
}

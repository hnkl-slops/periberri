import type { Monaco } from '@monaco-editor/react';
import type * as MonacoEditor from 'monaco-editor';

/** True when Monaco has nothing open or selected in the editor that Escape should end first. */
const ESCAPE_IS_FREE = [
  'editorTextFocus',
  '!editorHasSelection',
  '!editorHasMultipleSelections',
  '!findWidgetVisible',
  '!suggestWidgetVisible',
  '!parameterHintsVisible',
  '!referenceSearchVisible',
  '!markersNavigationVisible',
  '!inSnippetMode',
].join(' && ');

/** Makes Escape in `editor` call `close`, which `label` names. */
export function closeOnEscape(
  editor: MonacoEditor.editor.IStandaloneCodeEditor,
  monaco: Monaco,
  label: string,
  close: () => void,
): void {
  editor.addAction({
    id: 'periberri.closeEditor',
    label,
    keybindings: [monaco.KeyCode.Escape],
    keybindingContext: ESCAPE_IS_FREE,
    run: close,
  });
}

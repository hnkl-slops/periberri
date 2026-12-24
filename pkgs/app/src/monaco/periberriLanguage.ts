import type { Monaco } from '@monaco-editor/react';
import type * as MonacoEditor from 'monaco-editor';
import { CompletionItemKind } from '@periberri/dialogue/lsp';
import { studioStore } from '../state/studioStore.ts';
import { toProjectPath } from './setupMonacoTypeScript.ts';

let monacoPbtalkRegistered = false;

function mapLspKindToMonaco(
  monaco: Monaco,
  kind: CompletionItemKind,
): MonacoEditor.languages.CompletionItemKind {
  switch (kind) {
    case CompletionItemKind.Keyword:
      return monaco.languages.CompletionItemKind.Keyword;
    case CompletionItemKind.Function:
      return monaco.languages.CompletionItemKind.Function;
    case CompletionItemKind.Method:
      return monaco.languages.CompletionItemKind.Method;
    case CompletionItemKind.Variable:
      return monaco.languages.CompletionItemKind.Variable;
    case CompletionItemKind.Enum:
      return monaco.languages.CompletionItemKind.Enum;
    case CompletionItemKind.File:
      return monaco.languages.CompletionItemKind.File;
    case CompletionItemKind.Reference:
      return monaco.languages.CompletionItemKind.Reference;
    case CompletionItemKind.Event:
      return monaco.languages.CompletionItemKind.Event;
    default:
      return monaco.languages.CompletionItemKind.Text;
  }
}

/** Teaches Monaco the `.pbtalk` language: its colors, completion and hover. */
export function registerPeriBerriLanguage(monaco: Monaco): void {
  if (monacoPbtalkRegistered) return;
  monacoPbtalkRegistered = true;

  monaco.languages.register({
    id: 'periberri-pbtalk',
    extensions: ['.pbtalk'],
    aliases: ['PeriBerri Dialogue', 'pbtalk'],
  });

  monaco.languages.setMonarchTokensProvider('periberri-pbtalk', {
    tokenizer: {
      root: [
        [/\/\/.*$/, 'comment'],
        [/^---+\s*$/, 'keyword.pagebreak'],
        [/^\s*@(?:scene|proc|transition|parallel|if|else|goto)\b/, 'keyword.control'],
        [/^\s*@[a-zA-Z_][\w.-]*/, 'keyword.directive'],
        [/^\s*![a-zA-Z_][\w-]*/, 'type.cue'],
        [/^\s*>/, 'keyword.choice'],
        [/^[^\s@>!/:]+(?:\([^)]*\))?(?:\s+"[^"]*")?:/, 'variable.speaker'],
        [/#id:[^\s]+/, 'comment.lineid'],
        [/#voice:[^\s]+/, 'comment.lineid'],
        [/\[![^\]]+\]/, 'type.cue'],
        [/\[\/?~(?:[^\]"']|"[^"]*"|'[^']*')*\]/, 'tag.game'],
        [/\[(?:ruby=[^\]]+|\/ruby|em|\/em|wait|tcy|\/tcy|color=[^\]]+|\/color|speed=[^\]]+|\/speed)\]/, 'tag.markup'],
        [/"[^"]*"/, 'string'],
        [/\b\d+(?:\.\d+)?\b/, 'number'],
      ],
    },
  });

  monaco.editor.defineTheme('periberri-studio-light', {
    base: 'vs',
    inherit: true,
    rules: [
      { token: 'keyword.control', foreground: '0284c7', fontStyle: 'bold' },
      { token: 'keyword.directive', foreground: '0369a1' },
      { token: 'keyword.choice', foreground: '059669', fontStyle: 'bold' },
      { token: 'keyword.pagebreak', foreground: '8a8a93', fontStyle: 'bold' },
      { token: 'variable.speaker', foreground: 'b45309', fontStyle: 'bold' },
      { token: 'type.cue', foreground: 'db2777', fontStyle: 'bold' },
      { token: 'tag.markup', foreground: '7c3aed' },
      { token: 'tag.game', foreground: 'c026d3' },
      { token: 'comment.lineid', foreground: 'a1a1aa' },
      { token: 'comment', foreground: '71717a', fontStyle: 'italic' },
    ],
    colors: {
      'editor.background': '#ffffff',
      'editor.lineHighlightBackground': '#f7f7f9',
      'editorLineNumber.foreground': '#8a8a93',
      'editorLineNumber.activeForeground': '#111111',
    },
  });

  monaco.editor.defineTheme('periberri-studio-dark', {
    base: 'vs-dark',
    inherit: true,
    rules: [
      { token: 'keyword.control', foreground: '38bdf8', fontStyle: 'bold' },
      { token: 'keyword.directive', foreground: '7dd3fc' },
      { token: 'keyword.choice', foreground: '34d399', fontStyle: 'bold' },
      { token: 'keyword.pagebreak', foreground: '71717a', fontStyle: 'bold' },
      { token: 'variable.speaker', foreground: 'fbbf24', fontStyle: 'bold' },
      { token: 'type.cue', foreground: 'f472b6', fontStyle: 'bold' },
      { token: 'tag.markup', foreground: 'c4b5fd' },
      { token: 'tag.game', foreground: 'f0abfc' },
      { token: 'comment.lineid', foreground: '6b7280' },
      { token: 'comment', foreground: '94a3b8', fontStyle: 'italic' },
    ],
    colors: {
      'editor.background': '#1e1f24',
      'editor.lineHighlightBackground': '#262830',
      'editorLineNumber.foreground': '#7c828f',
      'editorLineNumber.activeForeground': '#38bdf8',
    },
  });

  monaco.languages.registerCompletionItemProvider('periberri-pbtalk', {
    triggerCharacters: ['@', ' ', '(', '=', '!', '~', ','],
    provideCompletionItems(model, position) {
      const uri = toProjectPath(model.uri);
      studioStore.lspService.updateDocument(uri, model.getValue());
      const items = studioStore.lspService.getCompletions(uri, {
        line: position.lineNumber - 1,
        character: position.column - 1,
      });
      const word = model.getWordUntilPosition(position);
      const range = {
        startLineNumber: position.lineNumber,
        endLineNumber: position.lineNumber,
        startColumn: word.startColumn,
        endColumn: word.endColumn,
      };
      return {
        suggestions: items.map((item) => ({
          label: item.label,
          kind: mapLspKindToMonaco(monaco, item.kind),
          detail: item.detail,
          documentation: item.documentation,
          insertText: item.insertText ?? item.label,
          range,
        })),
      };
    },
  });

  monaco.languages.registerHoverProvider('periberri-pbtalk', {
    provideHover(model, position) {
      const uri = toProjectPath(model.uri);
      studioStore.lspService.updateDocument(uri, model.getValue());
      const hover = studioStore.lspService.getHover(uri, {
        line: position.lineNumber - 1,
        character: position.column - 1,
      });
      if (!hover) return null;
      return {
        contents: [{ value: hover.contents.value }],
      };
    },
  });
}

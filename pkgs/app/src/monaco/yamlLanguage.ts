import type { Monaco } from '@monaco-editor/react';
import type * as MonacoEditor from 'monaco-editor';
import { configureMonacoYaml, type MonacoYaml, type SchemasSettings } from 'monaco-yaml';
import { findYamlProblems, listParentNames } from '../data/yamlProblems.ts';
import { createYamlSchemas, type YamlContext } from '../data/yamlSchemas.ts';
import { toProjectPath } from './setupMonacoTypeScript.ts';

const PROBLEM_OWNER = 'periberri-yaml';

let service: MonacoYaml | null = null;
let shownSchemas = '';
let context: YamlContext | null = null;

function start(monaco: Monaco, schemas: SchemasSettings[]): MonacoYaml {
  // A schema cannot offer these, because they depend on the rest of the file.
  monaco.languages.registerCompletionItemProvider('yaml', {
    triggerCharacters: [' '],
    provideCompletionItems(model, position) {
      const before = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
      if (context === null || !/^\s*(?:- )?parent:\s+\S*$/.test(before)) return { suggestions: [] };
      const { startColumn, endColumn } = model.getWordUntilPosition(position);
      const range = new monaco.Range(position.lineNumber, startColumn, position.lineNumber, endColumn);
      // The line itself is often not valid yet, and the names are on other lines.
      const others = model.getValue().split('\n').with(position.lineNumber - 1, '').join('\n');
      return {
        suggestions: listParentNames(others, context).map((name) => ({
          label: name,
          insertText: name,
          kind: monaco.languages.CompletionItemKind.Reference,
          range,
        })),
      };
    },
  });
  // `findYamlProblems` checks with the same schemas, in the language of Studio.
  return configureMonacoYaml(monaco, { schemas, validate: false, hoverSchemaSource: false, format: { enable: false } });
}

/**
 * Completes and checks the YAML files that editors show against what the project has now. Nothing is read while no
 * editor shows one, because that takes long in a large project.
 */
export function updateYamlLanguage(monaco: Monaco, readContext: () => YamlContext): void {
  const shown = monaco.editor.getEditors().flatMap((editor): MonacoEditor.editor.ITextModel[] => {
    const model = editor.getModel();
    return model !== null && 'getLanguageId' in model && model.getLanguageId() === 'yaml' ? [model] : [];
  });
  if (shown.length === 0) return;
  const next = readContext();
  context = next;
  const schemas = createYamlSchemas(next).map(({ name, fileMatch, schema }) => ({
    uri: `periberri://schemas/${name}.json`,
    fileMatch: [fileMatch],
    schema,
  }));
  const json = JSON.stringify(schemas);
  if (service === null) service = start(monaco, schemas);
  else if (json !== shownSchemas) void service.update({ ...service.getOptions(), schemas });
  shownSchemas = json;

  for (const model of shown) {
    const problems = findYamlProblems(toProjectPath(model.uri), model.getValue(), next);
    monaco.editor.setModelMarkers(
      model,
      PROBLEM_OWNER,
      problems.map(({ start: from, end: to, message }) => {
        const [start, end] = [model.getPositionAt(from), model.getPositionAt(to)];
        return {
          startLineNumber: start.lineNumber,
          startColumn: start.column,
          endLineNumber: end.lineNumber,
          endColumn: end.column,
          message,
          severity: monaco.MarkerSeverity.Error,
        };
      }),
    );
  }
}

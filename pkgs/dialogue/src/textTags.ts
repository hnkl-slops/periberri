import { forEachStatement, type PbtalkDocument, type SourceSpan, type TextPosition } from './ast.ts';
import type { ParsedMarkup } from './markup.ts';

/** What the code of a game says about a tag with `defineTextTag`. */
export interface TextTagDeclaration {
  readonly name: string;
  readonly args: readonly { readonly key: string; readonly defaultValue: number | string | boolean }[];
}

export interface TextTagProblem {
  /** Into the text that the markup was parsed from. */
  offset: number;
  length: number;
  code: 'unknown-text-tag' | 'unknown-text-tag-arg' | 'text-tag-arg-type';
  message: string;
}

/** Compares the text tags of one text with those that the game declares. */
export function checkTextTags({ textTags }: ParsedMarkup, declared: readonly TextTagDeclaration[]): TextTagProblem[] {
  return textTags.flatMap(({ name, args, sourceOffset, sourceLength }): TextTagProblem[] => {
    const tag = declared.find((candidate) => candidate.name === name);
    if (!tag) {
      return [{ offset: sourceOffset, length: sourceLength, code: 'unknown-text-tag', message: `No defineTextTag declares "[~${name}]"` }];
    }
    return args.flatMap(({ name: key, value, sourceOffset: offset, sourceLength: length }): TextTagProblem[] => {
      const arg = tag.args.find((candidate) => candidate.key === key);
      if (!arg) return [{ offset, length, code: 'unknown-text-tag-arg', message: `"[~${name}]" has no argument "${key}"` }];
      const wanted = typeof arg.defaultValue;
      if (typeof value === wanted) return [];
      return [{ offset, length, code: 'text-tag-arg-type', message: `"${key}" of "[~${name}]" takes a ${wanted}, not a ${typeof value}` }];
    });
  });
}

/** Where a part of the text of a line or a choice is in its script. A part does not reach over the end of a line. */
export function locateInText(rawText: string, lineStarts: readonly TextPosition[], offset: number, length: number): SourceSpan {
  const before = rawText.slice(0, offset).split('\n');
  const start = lineStarts[before.length - 1]!;
  const column = start.column + before.at(-1)!.length;
  return { line: start.line, column, endLine: start.line, endColumn: column + length };
}

/** Checks the text tags of every line and choice of a script. */
export function checkScriptTextTags(
  { preamble, procs, scenes }: PbtalkDocument,
  declared: readonly TextTagDeclaration[],
): (Pick<TextTagProblem, 'code' | 'message'> & { span: SourceSpan })[] {
  const problems: (Pick<TextTagProblem, 'code' | 'message'> & { span: SourceSpan })[] = [];
  for (const body of [preamble, ...procs.map((proc) => proc.body), ...scenes.map((scene) => scene.body)]) {
    forEachStatement(body, (stmt) => {
      const texts = stmt.kind === 'Utterance' ? [stmt] : stmt.kind === 'ChoiceGroup' ? stmt.choices : [];
      for (const { markup, rawText, lineStarts } of texts) {
        for (const { offset, length, code, message } of checkTextTags(markup, declared)) {
          problems.push({ code, message, span: locateInText(rawText, lineStarts, offset, length) });
        }
      }
    });
  }
  return problems;
}

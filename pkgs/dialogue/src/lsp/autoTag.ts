import type { StatementNode } from '../ast.ts';
import { parsePbtalk } from '../parser.ts';
import type { TextEdit } from './types.ts';

export interface EnsureLineIdsOptions {
  startIndex?: number;
  padWidth?: number;
  existingIds?: ReadonlySet<string>;
}

export interface EnsureLineIdsResult {
  text: string;
  edits: TextEdit[];
  addedIds: Array<{ id: string; line: number }>;
}

function collectStatements(
  stmts: readonly StatementNode[],
  usedIds: Set<string>,
  missingTargets: Array<{ lineNo: number }>,
): void {
  for (const stmt of stmts) {
    if (stmt.kind === 'Utterance') {
      if (stmt.lineId !== undefined) {
        usedIds.add(stmt.lineId);
      } else if (stmt.rawText.trim().length > 0) {
        missingTargets.push({ lineNo: stmt.lastTextLine });
      }
    } else if (stmt.kind === 'ChoiceGroup') {
      for (const ch of stmt.choices) {
        if (ch.lineId !== undefined) {
          usedIds.add(ch.lineId);
        } else {
          missingTargets.push({ lineNo: ch.headerLine });
        }
        collectStatements(ch.body, usedIds, missingTargets);
      }
    } else if (stmt.kind === 'If') {
      collectStatements(stmt.thenBody, usedIds, missingTargets);
      collectStatements(stmt.elseBody, usedIds, missingTargets);
    } else if (stmt.kind === 'Transition' || stmt.kind === 'Parallel') {
      collectStatements(stmt.body, usedIds, missingTargets);
    }
  }
}

/**
 * Automatically inserts stable `#id:<prefix>_NNN` metadata tags onto every utterance and choice
 * missing a `#id:` tag, returning both the updated text and LSP `TextEdit[]`.
 */
export function ensureLineIds(
  source: string,
  prefix: string,
  options?: EnsureLineIdsOptions,
): EnsureLineIdsResult {
  const doc = parsePbtalk(source);
  const usedIds = new Set<string>(options?.existingIds);
  const missingTargets: Array<{ lineNo: number }> = [];

  collectStatements(doc.preamble, usedIds, missingTargets);
  for (const scene of doc.scenes) {
    collectStatements(scene.body, usedIds, missingTargets);
  }
  for (const proc of doc.procs) {
    collectStatements(proc.body, usedIds, missingTargets);
  }

  const lineEnding = source.includes('\r\n') ? '\r\n' : '\n';
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const padWidth = options?.padWidth ?? 3;
  let counter = options?.startIndex ?? 1;

  const edits: TextEdit[] = [];
  const addedIds: Array<{ id: string; line: number }> = [];

  missingTargets.sort((a, b) => a.lineNo - b.lineNo);

  for (const target of missingTargets) {
    let nextId = '';
    while (true) {
      nextId = `${prefix}_${String(counter).padStart(padWidth, '0')}`;
      counter++;
      if (!usedIds.has(nextId)) {
        usedIds.add(nextId);
        break;
      }
    }

    const zeroLine = target.lineNo - 1;
    const rawLine = lines[zeroLine] ?? '';
    const trimmedEnd = rawLine.trimEnd();
    const insertCol = trimmedEnd.length;
    const suffix = trimmedEnd.length > 0 ? ` #id:${nextId}` : `#id:${nextId}`;

    edits.push({
      range: {
        start: { line: zeroLine, character: insertCol },
        end: { line: zeroLine, character: rawLine.length },
      },
      newText: suffix,
    });
    addedIds.push({ id: nextId, line: target.lineNo });
    lines[zeroLine] = `${trimmedEnd}${suffix}`;
  }

  return {
    text: lines.join(lineEnding),
    edits,
    addedIds,
  };
}

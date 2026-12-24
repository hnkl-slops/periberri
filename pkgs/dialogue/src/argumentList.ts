import type { ArgValue, DirectiveArg, PbtalkDiagnostic, SourceSpan } from './ast.ts';

export function makeSpan(line: number, column: number, endLine: number, endColumn: number): SourceSpan {
  return { line, column, endLine, endColumn };
}

interface ArgParseResult {
  args: DirectiveArg[];
  endPos: number;
}

/**
 * Parses comma- or space-separated directive arguments:
 * `alice, pose=uniform, face=shy, at=left`
 * `rule=blind_wipe, duration=0.8`
 * `bob`
 * `who, dy=dy, duration=0.12, ease=outQuad`
 */
export function parseArgumentList(
  input: string,
  lineNo: number,
  colOffset: number,
  stopChar: ')' | ']' | null,
  diagnostics: PbtalkDiagnostic[],
): ArgParseResult {
  const args: DirectiveArg[] = [];
  let pos = 0;

  const skipWs = (): void => {
    while (pos < input.length && (input[pos] === ' ' || input[pos] === '\t')) pos++;
  };

  const parseQuotedString = (): { value: string; start: number; end: number } => {
    const quote = input[pos]!;
    const start = pos;
    pos++;
    let value = '';
    let closed = false;
    while (pos < input.length) {
      const ch = input[pos]!;
      if (ch === '\\' && pos + 1 < input.length) {
        const next = input[pos + 1]!;
        if (next === 'n') value += '\n';
        else if (next === 't') value += '\t';
        else value += next;
        pos += 2;
        continue;
      }
      if (ch === quote) {
        pos++;
        closed = true;
        break;
      }
      value += ch;
      pos++;
    }
    if (!closed) {
      diagnostics.push({
        line: lineNo,
        column: colOffset + start,
        endLine: lineNo,
        endColumn: colOffset + pos,
        severity: 'error',
        code: 'unterminated-string',
        message: 'Unterminated string literal in directive argument',
      });
    }
    return { value, start, end: pos };
  };

  const parseAtomValue = (): { val: ArgValue; start: number; end: number } | null => {
    skipWs();
    if (pos >= input.length) return null;
    const ch = input[pos]!;
    if (ch === ',' || (stopChar !== null && ch === stopChar)) return null;

    if (ch === '"' || ch === "'") {
      const s = parseQuotedString();
      return { val: { kind: 'string', value: s.value }, start: s.start, end: s.end };
    }

    const start = pos;
    while (pos < input.length) {
      const c = input[pos]!;
      if (c === ' ' || c === '\t' || c === ',' || (stopChar !== null && c === stopChar)) break;
      pos++;
    }
    const token = input.slice(start, pos);
    if (token.length === 0) return null;

    if (token === 'true') {
      return { val: { kind: 'boolean', value: true }, start, end: pos };
    }
    if (token === 'false') {
      return { val: { kind: 'boolean', value: false }, start, end: pos };
    }
    if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(token)) {
      return { val: { kind: 'number', value: Number(token) }, start, end: pos };
    }
    return { val: { kind: 'ident', value: token }, start, end: pos };
  };

  while (pos < input.length) {
    skipWs();
    if (pos >= input.length) break;
    if (stopChar !== null && input[pos] === stopChar) {
      pos++;
      return { args, endPos: pos };
    }
    if (input[pos] === ',') {
      pos++;
      continue;
    }

    const argStart = pos;
    // Check if this is `key=value`
    let scan = pos;
    let eqPos = -1;
    if (input[scan] !== '"' && input[scan] !== "'") {
      while (scan < input.length) {
        const c = input[scan]!;
        if (c === '=') {
          eqPos = scan;
          break;
        }
        if (c === ' ' || c === '\t' || c === ',' || (stopChar !== null && c === stopChar)) {
          break;
        }
        scan++;
      }
    }

    if (eqPos !== -1) {
      const key = input.slice(pos, eqPos).trim();
      pos = eqPos + 1;
      const parsedVal = parseAtomValue();
      if (!parsedVal) {
        diagnostics.push({
          line: lineNo,
          column: colOffset + argStart,
          endLine: lineNo,
          endColumn: colOffset + pos,
          severity: 'error',
          code: 'missing-arg-value',
          message: `Missing value for argument "${key}"`,
        });
      } else {
        args.push({
          name: key,
          value: parsedVal.val,
          span: makeSpan(lineNo, colOffset + argStart, lineNo, colOffset + parsedVal.end),
        });
      }
    } else {
      const parsedVal = parseAtomValue();
      if (!parsedVal) {
        diagnostics.push({
          line: lineNo,
          column: colOffset + pos,
          endLine: lineNo,
          endColumn: colOffset + pos + 1,
          severity: 'error',
          code: 'unexpected-token',
          message: `Unexpected character "${input[pos]}" in directive arguments`,
        });
        pos++;
        continue;
      }
      args.push({
        value: parsedVal.val,
        span: makeSpan(lineNo, colOffset + parsedVal.start, lineNo, colOffset + parsedVal.end),
      });
    }

    skipWs();
    if (pos < input.length && input[pos] === ',') {
      pos++;
    }
  }

  if (stopChar !== null) {
    diagnostics.push({
      line: lineNo,
      column: colOffset + pos,
      endLine: lineNo,
      endColumn: colOffset + pos + 1,
      severity: 'error',
      code: 'unclosed-paren',
      message: `Expected closing "${stopChar}" in call arguments`,
    });
  }

  return { args, endPos: pos };
}

import type {
  ArgValue,
  ChoiceGroupNode,
  ChoiceItemNode,
  CueBlockNode,
  DirectiveArg,
  DirectiveNode,
  ExprNode,
  IfNode,
  PageBreakNode,
  ParallelNode,
  PbtalkDiagnostic,
  PbtalkDocument,
  ProcDefNode,
  ProcParam,
  SceneNode,
  SourceSpan,
  StatementNode,
  TextPosition,
  TransitionNode,
  UtteranceNode,
} from './ast.ts';
import { makeSpan, parseArgumentList } from './argumentList.ts';
import { parseInlineMarkup, type ParsedMarkup } from './markup.ts';
import { locateInText } from './textTags.ts';

interface RawLine {
  lineNo: number; // 1-based
  raw: string;
  indent: number;
  trimmed: string;
  isBlank: boolean;
  isComment: boolean;
}

const IDENT_CHAR_RE = /^[\p{L}\p{N}_.-]$/u;
const IDENT_START_RE = /^[\p{L}_]$/u;
const SIMPLE_IDENT_RE = /^[\p{L}_][\p{L}\p{N}_-]*$/u;
const DOTTED_IDENT_RE = /^[\p{L}_][\p{L}\p{N}_-]*(?:\.[\p{L}_][\p{L}\p{N}_-]*)*$/u;

function measureIndent(line: string): number {
  let count = 0;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === ' ') count += 1;
    else if (ch === '\t') count += 2;
    else break;
  }
  return count;
}

function splitLines(source: string): RawLine[] {
  const normalized = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const rawLines = normalized.split('\n');
  const result: RawLine[] = new Array(rawLines.length);
  for (let i = 0; i < rawLines.length; i++) {
    const raw = rawLines[i]!;
    const indent = measureIndent(raw);
    const trimmed = raw.trim();
    const isBlank = trimmed.length === 0;
    const isComment = trimmed.startsWith('//');
    result[i] = {
      lineNo: i + 1,
      raw,
      indent,
      trimmed,
      isBlank,
      isComment,
    };
  }
  return result;
}

/**
 * Strips trailing `// ...` comment outside quotes from a directive or expression line.
 */
function stripInlineComment(text: string): string {
  let inQuote: '"' | "'" | null = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuote) {
      if (ch === '\\' && i + 1 < text.length) {
        i++;
        continue;
      }
      if (ch === inQuote) inQuote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch;
      continue;
    }
    if (ch === '/' && i + 1 < text.length && text[i + 1] === '/') {
      return text.slice(0, i).trimEnd();
    }
  }
  return text;
}

interface ExprToken {
  type:
    | 'ident'
    | 'number'
    | 'string'
    | 'boolean'
    | 'lparen'
    | 'rparen'
    | 'comma'
    | 'eq'
    | 'op'
    | 'eof';
  text: string;
  start: number;
  end: number;
}

function tokenizeExpr(
  input: string,
  lineNo: number,
  colOffset: number,
  diagnostics: PbtalkDiagnostic[],
): ExprToken[] {
  const tokens: ExprToken[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i]!;
    if (ch === ' ' || ch === '\t') {
      i++;
      continue;
    }

    // Two-char operators
    const two = input.slice(i, i + 2);
    if (two === '&&' || two === '||' || two === '==' || two === '!=' || two === '<=' || two === '>=') {
      tokens.push({ type: 'op', text: two, start: i, end: i + 2 });
      i += 2;
      continue;
    }

    if (ch === '!' || ch === '<' || ch === '>' || ch === '-') {
      // Negative number literal if `-` followed immediately by digit
      if (ch === '-' && i + 1 < input.length && /\d/.test(input[i + 1]!)) {
        const start = i;
        i++;
        while (i < input.length && /[\d.]/.test(input[i]!)) i++;
        tokens.push({ type: 'number', text: input.slice(start, i), start, end: i });
        continue;
      }
      tokens.push({ type: 'op', text: ch, start: i, end: i + 1 });
      i++;
      continue;
    }

    if (ch === '(') {
      tokens.push({ type: 'lparen', text: '(', start: i, end: i + 1 });
      i++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen', text: ')', start: i, end: i + 1 });
      i++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma', text: ',', start: i, end: i + 1 });
      i++;
      continue;
    }
    if (ch === '=') {
      tokens.push({ type: 'eq', text: '=', start: i, end: i + 1 });
      i++;
      continue;
    }

    if (ch === '"' || ch === "'") {
      const quote = ch;
      const start = i;
      i++;
      let value = '';
      let closed = false;
      while (i < input.length) {
        const c = input[i]!;
        if (c === '\\' && i + 1 < input.length) {
          value += input[i + 1]!;
          i += 2;
          continue;
        }
        if (c === quote) {
          i++;
          closed = true;
          break;
        }
        value += c;
        i++;
      }
      if (!closed) {
        diagnostics.push({
          line: lineNo,
          column: colOffset + start,
          endLine: lineNo,
          endColumn: colOffset + i,
          severity: 'error',
          code: 'unterminated-string',
          message: 'Unterminated string literal in expression',
        });
      }
      tokens.push({ type: 'string', text: value, start, end: i });
      continue;
    }

    if (/\d/.test(ch)) {
      const start = i;
      while (i < input.length && /[\d.]/.test(input[i]!)) i++;
      tokens.push({ type: 'number', text: input.slice(start, i), start, end: i });
      continue;
    }

    if (IDENT_START_RE.test(ch)) {
      const start = i;
      while (i < input.length && IDENT_CHAR_RE.test(input[i]!)) i++;
      const text = input.slice(start, i);
      if (text === 'true' || text === 'false') {
        tokens.push({ type: 'boolean', text, start, end: i });
      } else if (text === 'and') {
        tokens.push({ type: 'op', text: '&&', start, end: i });
      } else if (text === 'or') {
        tokens.push({ type: 'op', text: '||', start, end: i });
      } else if (text === 'not') {
        tokens.push({ type: 'op', text: '!', start, end: i });
      } else {
        tokens.push({ type: 'ident', text, start, end: i });
      }
      continue;
    }

    diagnostics.push({
      line: lineNo,
      column: colOffset + i,
      endLine: lineNo,
      endColumn: colOffset + i + 1,
      severity: 'error',
      code: 'unexpected-token',
      message: `Unexpected character "${ch}" in expression`,
    });
    i++;
  }

  tokens.push({ type: 'eof', text: '', start: input.length, end: input.length });
  return tokens;
}

function parseExpression(
  input: string,
  lineNo: number,
  colOffset: number,
  diagnostics: PbtalkDiagnostic[],
): ExprNode {
  const tokens = tokenizeExpr(input, lineNo, colOffset, diagnostics);
  let idx = 0;

  const peek = (): ExprToken => tokens[idx] ?? tokens[tokens.length - 1]!;
  const next = (): ExprToken => {
    const t = peek();
    if (idx < tokens.length - 1) idx++;
    return t;
  };
  const spanOf = (start: number, end: number): SourceSpan =>
    makeSpan(lineNo, colOffset + start, lineNo, colOffset + end);

  const parseOr = (): ExprNode => {
    let left = parseAnd();
    while (peek().type === 'op' && peek().text === '||') {
      next();
      const right = parseAnd();
      left = {
        kind: 'Binary',
        op: '||',
        left,
        right,
        span: makeSpan(left.span.line, left.span.column, right.span.endLine, right.span.endColumn),
      };
    }
    return left;
  };

  const parseAnd = (): ExprNode => {
    let left = parseComparison();
    while (peek().type === 'op' && peek().text === '&&') {
      next();
      const right = parseComparison();
      left = {
        kind: 'Binary',
        op: '&&',
        left,
        right,
        span: makeSpan(left.span.line, left.span.column, right.span.endLine, right.span.endColumn),
      };
    }
    return left;
  };

  const parseComparison = (): ExprNode => {
    let left = parseUnary();
    while (
      peek().type === 'op' &&
      (peek().text === '==' ||
        peek().text === '!=' ||
        peek().text === '<' ||
        peek().text === '<=' ||
        peek().text === '>' ||
        peek().text === '>=')
    ) {
      const op = next().text as '==' | '!=' | '<' | '<=' | '>' | '>=';
      const right = parseUnary();
      left = {
        kind: 'Binary',
        op,
        left,
        right,
        span: makeSpan(left.span.line, left.span.column, right.span.endLine, right.span.endColumn),
      };
    }
    return left;
  };

  const parseUnary = (): ExprNode => {
    if (peek().type === 'op' && (peek().text === '!' || peek().text === '-')) {
      const opTok = next();
      const operand = parseUnary();
      return {
        kind: 'Unary',
        op: opTok.text as '!' | '-',
        operand,
        span: makeSpan(
          lineNo,
          colOffset + opTok.start,
          operand.span.endLine,
          operand.span.endColumn,
        ),
      };
    }
    return parsePrimary();
  };

  const parseCallArgs = (): { args: DirectiveArg[]; end: number } => {
    const args: DirectiveArg[] = [];
    while (peek().type !== 'rparen' && peek().type !== 'eof') {
      const first = peek();
      let argName: string | undefined;
      if (first.type === 'ident' && tokens[idx + 1]?.type === 'eq') {
        argName = next().text;
        next(); // consume '='
      }
      const valTok = next();
      let val: ArgValue;
      if (valTok.type === 'string') val = { kind: 'string', value: valTok.text };
      else if (valTok.type === 'number') val = { kind: 'number', value: Number(valTok.text) };
      else if (valTok.type === 'boolean') val = { kind: 'boolean', value: valTok.text === 'true' };
      else val = { kind: 'ident', value: valTok.text };

      args.push({
        ...(argName !== undefined ? { name: argName } : {}),
        value: val,
        span: spanOf(first.start, valTok.end),
      });

      if (peek().type === 'comma') next();
      else break;
    }
    const closeTok = peek().type === 'rparen' ? next() : peek();
    if (closeTok.type !== 'rparen') {
      diagnostics.push({
        line: lineNo,
        column: colOffset + closeTok.start,
        endLine: lineNo,
        endColumn: colOffset + closeTok.end + 1,
        severity: 'error',
        code: 'unclosed-paren',
        message: 'Expected ")" after call arguments',
      });
    }
    return { args, end: closeTok.end };
  };

  const parsePrimary = (): ExprNode => {
    const tok = peek();
    if (tok.type === 'lparen') {
      next();
      const expr = parseOr();
      if (peek().type === 'rparen') {
        next();
      } else {
        diagnostics.push({
          line: lineNo,
          column: colOffset + peek().start,
          endLine: lineNo,
          endColumn: colOffset + peek().end + 1,
          severity: 'error',
          code: 'unclosed-paren',
          message: 'Expected closing ")" in expression',
        });
      }
      return expr;
    }
    if (tok.type === 'boolean') {
      next();
      return { kind: 'Literal', value: tok.text === 'true', span: spanOf(tok.start, tok.end) };
    }
    if (tok.type === 'number') {
      next();
      return { kind: 'Literal', value: Number(tok.text), span: spanOf(tok.start, tok.end) };
    }
    if (tok.type === 'string') {
      next();
      return { kind: 'Literal', value: tok.text, span: spanOf(tok.start, tok.end) };
    }
    if (tok.type === 'ident') {
      next();
      if (peek().type === 'lparen') {
        next(); // '('
        const { args, end } = parseCallArgs();
        return {
          kind: 'Call',
          target: tok.text,
          args,
          span: spanOf(tok.start, end),
        };
      }
      return { kind: 'Ident', name: tok.text, span: spanOf(tok.start, tok.end) };
    }

    diagnostics.push({
      line: lineNo,
      column: colOffset + tok.start,
      endLine: lineNo,
      endColumn: colOffset + tok.end + 1,
      severity: 'error',
      code: 'expected-expression',
      message: 'Expected expression',
    });
    return { kind: 'Literal', value: false, span: spanOf(tok.start, tok.end) };
  };

  return parseOr();
}

interface ExtractedTags {
  cleanedText: string;
  lineId?: string;
  lineIdSpan?: SourceSpan;
  voice?: string;
  voiceSpan?: SourceSpan;
}

/**
 * Extracts trailing `#id:xxx` and `#voice:xxx` metadata tags from the end of a line.
 */
function extractTrailingTags(lineText: string, lineNo: number, lineColOffset: number): ExtractedTags {
  let working = lineText;
  let lineId: string | undefined;
  let lineIdSpan: SourceSpan | undefined;
  let voice: string | undefined;
  let voiceSpan: SourceSpan | undefined;

  // Iteratively strip trailing #id:... or #voice:... tags from the end
  while (true) {
    const match = /\s*#(id|voice):([^\s#]+)\s*$/.exec(working);
    if (!match) break;
    const tagKind = match[1]!;
    const tagVal = match[2]!;
    const hashPos = working.indexOf(`#${tagKind}:`, match.index);
    const span = makeSpan(
      lineNo,
      lineColOffset + hashPos,
      lineNo,
      lineColOffset + hashPos + tagKind.length + 2 + tagVal.length,
    );
    if (tagKind === 'id' && lineId === undefined) {
      lineId = tagVal;
      lineIdSpan = span;
    } else if (tagKind === 'voice' && voice === undefined) {
      voice = tagVal;
      voiceSpan = span;
    }
    working = working.slice(0, match.index);
  }

  return {
    cleanedText: working,
    ...(lineId !== undefined ? { lineId, lineIdSpan } : {}),
    ...(voice !== undefined ? { voice, voiceSpan } : {}),
  };
}

interface SpeakerHeaderMatch {
  speaker: string;
  speakerSpan: SourceSpan;
  face?: string;
  faceSpan?: SourceSpan;
  displayName?: string;
  inlineText: string;
}

/**
 * Matches speaker headers:
 * - `アリス(shy) "？？？":`
 * - `alice(shy) as "？？？":`
 * - `alice(smile): 「こんにちは」`
 * - `alice:`
 * Rejects prose containing colons like `時刻は 12:30 だった。` or URLs `https://...`.
 */
function tryParseSpeakerHeader(trimmed: string, lineNo: number, indentCol: number): SpeakerHeaderMatch | null {
  // Match: <speaker> [ (face) ] [ [as] "displayName" ] : [inlineText]
  const re =
    /^([\p{L}_][\p{L}\p{N}_-]*)(?:\(([^()]+)\))?(?:\s+(?:as\s+)?"([^"]*)")?\s*:(.*)$/u;
  const m = re.exec(trimmed);
  if (!m) return null;

  const speaker = m[1]!;
  const faceRaw = m[2];
  const displayName = m[3];
  const afterColon = m[4] ?? '';

  // Reject URL schemes like http:// or https://
  if (afterColon.startsWith('//')) return null;
  // Reject bare identifier immediately followed by digit without space like `foo:123` unless face or displayName was specified
  if (faceRaw === undefined && displayName === undefined && afterColon.length > 0 && !/^\s/.test(afterColon)) {
    // Allow Japanese opening quotes right after colon like `alice:「こんにちは」`
    if (!afterColon.startsWith('「') && !afterColon.startsWith('『') && !afterColon.startsWith('（')) {
      return null;
    }
  }

  const speakerSpan = makeSpan(lineNo, indentCol, lineNo, indentCol + speaker.length);
  let face: string | undefined;
  let faceSpan: SourceSpan | undefined;
  if (faceRaw !== undefined) {
    face = faceRaw.trim();
    const faceStart = trimmed.indexOf('(') + 1;
    faceSpan = makeSpan(lineNo, indentCol + faceStart, lineNo, indentCol + faceStart + faceRaw.length);
  }

  return {
    speaker,
    speakerSpan,
    ...(face !== undefined ? { face, faceSpan } : {}),
    ...(displayName !== undefined ? { displayName } : {}),
    inlineText: afterColon.trim(),
  };
}

class PbtalkParser {
  private readonly lines: RawLine[];
  private readonly diagnostics: PbtalkDiagnostic[] = [];
  private cursor = 0;

  constructor(source: string) {
    this.lines = splitLines(source);
  }

  parse(): PbtalkDocument {
    const procs: ProcDefNode[] = [];
    const scenes: SceneNode[] = [];
    const preamble: StatementNode[] = [];
    let currentScene: SceneNode | null = null;

    while (this.cursor < this.lines.length) {
      const line = this.lines[this.cursor]!;
      if (line.isBlank || line.isComment) {
        this.cursor++;
        continue;
      }

      if (line.indent === 0 && line.trimmed.startsWith('@proc')) {
        const after = line.trimmed.slice(5);
        if (after.length === 0 || /\s/.test(after[0]!)) {
          procs.push(this.parseProcDef());
          continue;
        }
      }

      if (line.indent === 0 && line.trimmed.startsWith('@scene')) {
        const after = line.trimmed.slice(6);
        if (after.length === 0 || /\s/.test(after[0]!)) {
          currentScene = this.parseSceneHeader();
          scenes.push(currentScene);
          continue;
        }
      }

      const stmt = this.parseStatement(0);
      if (stmt) {
        if (currentScene) {
          currentScene.body.push(stmt);
          currentScene.span = makeSpan(
            currentScene.span.line,
            currentScene.span.column,
            stmt.span.endLine,
            stmt.span.endColumn,
          );
        } else {
          preamble.push(stmt);
        }
      }
    }

    return { procs, scenes, preamble, diagnostics: this.diagnostics };
  }

  private parseProcDef(): ProcDefNode {
    const line = this.lines[this.cursor]!;
    const baseIndent = line.indent;
    const clean = stripInlineComment(line.trimmed);
    const colStart = line.indent + 1;
    this.cursor++;

    // Format: @proc name(who, dy=12)
    const rest = clean.slice(5).trim();
    const parenOpen = rest.indexOf('(');
    const parenClose = rest.lastIndexOf(')');

    let name = '';
    const params: ProcParam[] = [];
    let nameSpan = makeSpan(line.lineNo, colStart, line.lineNo, colStart + clean.length);

    if (parenOpen === -1) {
      name = rest.split(/\s+/)[0] ?? '';
      if (!SIMPLE_IDENT_RE.test(name)) {
        this.diagnostics.push({
          line: line.lineNo,
          column: colStart,
          endLine: line.lineNo,
          endColumn: colStart + clean.length,
          severity: 'error',
          code: 'invalid-proc-header',
          message: `Invalid @proc declaration: "${clean}"`,
        });
      }
    } else {
      name = rest.slice(0, parenOpen).trim();
      const nameIdx = line.raw.indexOf(name, line.indent + 5);
      if (nameIdx !== -1) {
        nameSpan = makeSpan(line.lineNo, nameIdx + 1, line.lineNo, nameIdx + 1 + name.length);
      }
      if (!SIMPLE_IDENT_RE.test(name)) {
        this.diagnostics.push({
          line: line.lineNo,
          column: colStart,
          endLine: line.lineNo,
          endColumn: colStart + clean.length,
          severity: 'error',
          code: 'invalid-proc-name',
          message: `Invalid @proc name "${name}"`,
        });
      }
      if (parenClose === -1 || parenClose < parenOpen) {
        this.diagnostics.push({
          line: line.lineNo,
          column: colStart + parenOpen,
          endLine: line.lineNo,
          endColumn: colStart + clean.length,
          severity: 'error',
          code: 'unclosed-paren',
          message: 'Missing closing ")" in @proc parameter list',
        });
      } else {
        const paramBody = rest.slice(parenOpen + 1, parenClose).trim();
        if (paramBody.length > 0) {
          const parsed = parseArgumentList(
            paramBody,
            line.lineNo,
            colStart + 6 + parenOpen + 1,
            null,
            this.diagnostics,
          );
          for (const arg of parsed.args) {
            if (arg.name !== undefined) {
              params.push({
                name: arg.name,
                defaultValue: arg.value,
                span: arg.span,
              });
            } else if (arg.value.kind === 'ident') {
              params.push({
                name: arg.value.value,
                span: arg.span,
              });
            } else {
              this.diagnostics.push({
                line: arg.span.line,
                column: arg.span.column,
                endLine: arg.span.endLine,
                endColumn: arg.span.endColumn,
                severity: 'error',
                code: 'invalid-proc-param',
                message: 'Expected parameter name in @proc header',
              });
            }
          }
        }
      }
    }

    const body = this.parseIndentedBlock(baseIndent);
    const endLine = body.length > 0 ? body[body.length - 1]!.span.endLine : line.lineNo;
    const endColumn =
      body.length > 0 ? body[body.length - 1]!.span.endColumn : colStart + line.trimmed.length;

    return {
      kind: 'ProcDef',
      name,
      nameSpan,
      params,
      body,
      span: makeSpan(line.lineNo, colStart, endLine, endColumn),
    };
  }

  private parseSceneHeader(): SceneNode {
    const line = this.lines[this.cursor]!;
    const clean = stripInlineComment(line.trimmed);
    const colStart = line.indent + 1;
    this.cursor++;

    const rest = clean.slice(6).trim();
    const restColOffset = line.raw.indexOf(rest, line.indent + 6) + 1;
    const { args } = parseArgumentList(rest, line.lineNo, Math.max(colStart, restColOffset), null, this.diagnostics);

    let name = '';
    let nameSpan = makeSpan(line.lineNo, colStart, line.lineNo, colStart + clean.length);
    let title: string | undefined;

    const first = args[0];
    if (first && first.name === undefined && (first.value.kind === 'ident' || first.value.kind === 'string')) {
      name = first.value.value;
      nameSpan = first.span;
    } else {
      this.diagnostics.push({
        line: line.lineNo,
        column: colStart,
        endLine: line.lineNo,
        endColumn: colStart + clean.length,
        severity: 'error',
        code: 'missing-scene-name',
        message: '@scene requires a scene identifier name',
      });
    }

    for (const arg of args) {
      if (arg.name === 'title' && arg.value.kind === 'string') {
        title = arg.value.value;
      }
    }

    return {
      kind: 'Scene',
      name,
      nameSpan,
      ...(title !== undefined ? { title } : {}),
      args: args.slice(1),
      body: [],
      span: makeSpan(line.lineNo, colStart, line.lineNo, colStart + line.trimmed.length),
    };
  }

  private parseIndentedBlock(parentIndent: number): StatementNode[] {
    const statements: StatementNode[] = [];
    let blockIndent: number | null = null;

    while (this.cursor < this.lines.length) {
      const line = this.lines[this.cursor]!;
      if (line.isBlank || line.isComment) {
        this.cursor++;
        continue;
      }
      if (line.indent <= parentIndent) {
        break;
      }
      // Stop at top-level @scene or @proc
      if (line.indent === 0 && (line.trimmed.startsWith('@scene') || line.trimmed.startsWith('@proc'))) {
        break;
      }
      if (blockIndent === null) {
        blockIndent = line.indent;
      }
      const stmt = this.parseStatement(blockIndent);
      if (stmt) statements.push(stmt);
    }

    return statements;
  }

  private parseStatement(expectedIndent: number): StatementNode | null {
    const line = this.lines[this.cursor]!;
    if (line.isBlank || line.isComment) {
      this.cursor++;
      return null;
    }

    const trimmed = line.trimmed;

    if (trimmed === '---') {
      this.cursor++;
      const colStart = line.indent + 1;
      const node: PageBreakNode = {
        kind: 'PageBreak',
        span: makeSpan(line.lineNo, colStart, line.lineNo, colStart + 3),
      };
      return node;
    }

    if (trimmed.startsWith('>')) {
      return this.parseChoiceGroup(line.indent);
    }

    if (trimmed.startsWith('@')) {
      return this.parseAtDirective();
    }

    if (trimmed.startsWith('!')) {
      // Stray `!cue` outside utterance — record diagnostic and skip block for recovery
      const colStart = line.indent + 1;
      this.diagnostics.push({
        line: line.lineNo,
        column: colStart,
        endLine: line.lineNo,
        endColumn: colStart + trimmed.length,
        severity: 'error',
        code: 'orphan-cue',
        message: 'Inline cue block "!name" must be indented directly beneath an utterance',
      });
      this.cursor++;
      this.parseIndentedBlock(line.indent);
      return null;
    }

    return this.parseUtterance(expectedIndent);
  }

  private parseAtDirective(): StatementNode | null {
    const line = this.lines[this.cursor]!;
    const baseIndent = line.indent;
    const colStart = line.indent + 1;
    const clean = stripInlineComment(line.trimmed);

    // Extract directive name after `@`
    const afterAt = clean.slice(1);
    let nameEnd = 0;
    while (nameEnd < afterAt.length) {
      const ch = afterAt[nameEnd]!;
      if (ch === ' ' || ch === '\t' || ch === '(') break;
      nameEnd++;
    }
    const name = afterAt.slice(0, nameEnd);
    const nameSpan = makeSpan(line.lineNo, colStart + 1, line.lineNo, colStart + 1 + name.length);

    if (!DOTTED_IDENT_RE.test(name)) {
      this.diagnostics.push({
        line: line.lineNo,
        column: colStart,
        endLine: line.lineNo,
        endColumn: colStart + clean.length,
        severity: 'error',
        code: 'invalid-directive',
        message: `Invalid directive syntax: "${clean}"`,
      });
      this.cursor++;
      return null;
    }

    const restRaw = afterAt.slice(nameEnd);
    const restTrimmed = restRaw.trim();
    const restOffset = colStart + 1 + nameEnd + (restRaw.length - restRaw.trimStart().length);

    if (name === 'transition') {
      this.cursor++;
      const { args } = parseArgumentList(restTrimmed, line.lineNo, restOffset, null, this.diagnostics);
      const body = this.parseIndentedBlock(baseIndent);
      const endLine = body.length > 0 ? body[body.length - 1]!.span.endLine : line.lineNo;
      const endColumn =
        body.length > 0 ? body[body.length - 1]!.span.endColumn : colStart + line.trimmed.length;
      const node: TransitionNode = {
        kind: 'Transition',
        args,
        body,
        span: makeSpan(line.lineNo, colStart, endLine, endColumn),
      };
      return node;
    }

    if (name === 'parallel') {
      this.cursor++;
      const { args } =
        restTrimmed.length > 0
          ? parseArgumentList(restTrimmed, line.lineNo, restOffset, null, this.diagnostics)
          : { args: [] };
      const body = this.parseIndentedBlock(baseIndent);
      const endLine = body.length > 0 ? body[body.length - 1]!.span.endLine : line.lineNo;
      const endColumn =
        body.length > 0 ? body[body.length - 1]!.span.endColumn : colStart + line.trimmed.length;
      const node: ParallelNode = {
        kind: 'Parallel',
        args,
        body,
        span: makeSpan(line.lineNo, colStart, endLine, endColumn),
      };
      return node;
    }

    // @if ... / optional @else
    if (name === 'if') {
      this.cursor++;
      const condition = parseExpression(restTrimmed, line.lineNo, restOffset, this.diagnostics);
      const thenBody = this.parseIndentedBlock(baseIndent);
      let elseBody: StatementNode[] = [];
      let endLine = thenBody.length > 0 ? thenBody[thenBody.length - 1]!.span.endLine : line.lineNo;
      let endColumn =
        thenBody.length > 0
          ? thenBody[thenBody.length - 1]!.span.endColumn
          : colStart + line.trimmed.length;

      // Peek for matching @else at same indent
      const saved = this.cursor;
      while (this.cursor < this.lines.length) {
        const peekLine = this.lines[this.cursor]!;
        if (peekLine.isBlank || peekLine.isComment) {
          this.cursor++;
          continue;
        }
        if (peekLine.indent === baseIndent && stripInlineComment(peekLine.trimmed) === '@else') {
          this.cursor++;
          elseBody = this.parseIndentedBlock(baseIndent);
          if (elseBody.length > 0) {
            endLine = elseBody[elseBody.length - 1]!.span.endLine;
            endColumn = elseBody[elseBody.length - 1]!.span.endColumn;
          } else {
            endLine = peekLine.lineNo;
            endColumn = peekLine.indent + 1 + peekLine.trimmed.length;
          }
          break;
        }
        this.cursor = saved;
        break;
      }

      const node: IfNode = {
        kind: 'If',
        condition,
        thenBody,
        elseBody,
        span: makeSpan(line.lineNo, colStart, endLine, endColumn),
      };
      return node;
    }

    if (name === 'else') {
      this.diagnostics.push({
        line: line.lineNo,
        column: colStart,
        endLine: line.lineNo,
        endColumn: colStart + clean.length,
        severity: 'error',
        code: 'orphan-else',
        message: '@else without matching @if',
      });
      this.cursor++;
      this.parseIndentedBlock(baseIndent);
      return null;
    }

    // Regular directive or @proc / @namespace.proc(...) call
    this.cursor++;
    let isCallSyntax = false;
    let args: DirectiveArg[] = [];

    if (restTrimmed.startsWith('(')) {
      isCallSyntax = true;
      const parsed = parseArgumentList(
        restTrimmed.slice(1),
        line.lineNo,
        restOffset + 1,
        ')',
        this.diagnostics,
      );
      args = parsed.args;
    } else if (restTrimmed.length > 0) {
      const parsed = parseArgumentList(restTrimmed, line.lineNo, restOffset, null, this.diagnostics);
      args = parsed.args;
    }

    const node: DirectiveNode = {
      kind: 'Directive',
      name,
      nameSpan,
      args,
      isCallSyntax,
      span: makeSpan(line.lineNo, colStart, line.lineNo, colStart + clean.length),
    };
    return node;
  }

  private parseChoiceGroup(groupIndent: number): ChoiceGroupNode {
    const choices: ChoiceItemNode[] = [];
    const startLine = this.lines[this.cursor]!;

    while (this.cursor < this.lines.length) {
      const line = this.lines[this.cursor]!;
      if (line.isBlank || line.isComment) {
        // Peek ahead: if another `>` at the same indent follows blank/comment lines, keep grouping
        let look = this.cursor + 1;
        while (look < this.lines.length && (this.lines[look]!.isBlank || this.lines[look]!.isComment)) {
          look++;
        }
        if (look < this.lines.length && this.lines[look]!.indent === groupIndent && this.lines[look]!.trimmed.startsWith('>')) {
          this.cursor++;
          continue;
        }
        break;
      }

      if (line.indent !== groupIndent || !line.trimmed.startsWith('>')) {
        break;
      }

      const colStart = line.indent + 1;
      const afterArrowRaw = line.trimmed.slice(1);
      const afterArrow = afterArrowRaw.trimStart();
      const textColOffset = colStart + 1 + (afterArrowRaw.length - afterArrow.length);
      const tags = extractTrailingTags(afterArrow, line.lineNo, textColOffset);
      const rawText = tags.cleanedText.trim();
      const markup = parseInlineMarkup(rawText);

      const lineStarts = [{ line: line.lineNo, column: textColOffset }];
      this.reportMarkupProblems(markup, lineStarts);

      this.cursor++;
      const body = this.parseIndentedBlock(groupIndent);
      const endLine = body.length > 0 ? body[body.length - 1]!.span.endLine : line.lineNo;
      const endColumn =
        body.length > 0 ? body[body.length - 1]!.span.endColumn : colStart + line.trimmed.length;

      choices.push({
        kind: 'ChoiceItem',
        rawText,
        lineStarts,
        markup,
        ...(tags.lineId !== undefined ? { lineId: tags.lineId, lineIdSpan: tags.lineIdSpan } : {}),
        body,
        headerLine: line.lineNo,
        span: makeSpan(line.lineNo, colStart, endLine, endColumn),
      });
    }

    const last = choices[choices.length - 1]!;
    return {
      kind: 'ChoiceGroup',
      choices,
      span: makeSpan(startLine.lineNo, startLine.indent + 1, last.span.endLine, last.span.endColumn),
    };
  }

  private reportMarkupProblems({ raw, diagnostics }: ParsedMarkup, lineStarts: readonly TextPosition[]): void {
    for (const { offset, length, code, message } of diagnostics) {
      this.diagnostics.push({ ...locateInText(raw, lineStarts, offset, length), severity: 'error', code, message });
    }
  }

  private parseUtterance(baseIndent: number): UtteranceNode {
    const firstLine = this.lines[this.cursor]!;
    const utteranceIndent = firstLine.indent;
    const colStart = utteranceIndent + 1;

    let speaker: string | undefined;
    let speakerSpan: SourceSpan | undefined;
    let face: string | undefined;
    let faceSpan: SourceSpan | undefined;
    let displayName: string | undefined;

    const textLines: Array<{ lineNo: number; text: string; colOffset: number }> = [];

    const header = tryParseSpeakerHeader(firstLine.trimmed, firstLine.lineNo, colStart);
    if (header) {
      speaker = header.speaker;
      speakerSpan = header.speakerSpan;
      face = header.face;
      faceSpan = header.faceSpan;
      displayName = header.displayName;
      if (header.inlineText.length > 0) {
        const inlinePos = firstLine.raw.indexOf(header.inlineText, firstLine.indent);
        textLines.push({
          lineNo: firstLine.lineNo,
          text: header.inlineText,
          colOffset: inlinePos >= 0 ? inlinePos + 1 : colStart,
        });
      }
      this.cursor++;
    }

    // Consume contiguous prose lines belonging to this utterance paragraph
    while (this.cursor < this.lines.length) {
      const line = this.lines[this.cursor]!;
      if (line.isBlank) break;
      if (line.isComment) break;

      // Indented `!cue` attaches to this utterance; stop text collection
      if (line.indent > utteranceIndent && line.trimmed.startsWith('!')) {
        break;
      }

      // Dedented below expected block indent -> end utterance
      if (line.indent < baseIndent) {
        break;
      }

      // Directives, choices, page breaks terminate prose paragraph
      if (
        line.trimmed.startsWith('@') ||
        line.trimmed.startsWith('>') ||
        line.trimmed === '---' ||
        line.trimmed.startsWith('!')
      ) {
        break;
      }

      // If we already have prose lines and see a new speaker header, end this utterance
      if (textLines.length > 0 && tryParseSpeakerHeader(line.trimmed, line.lineNo, line.indent + 1)) {
        break;
      }

      textLines.push({
        lineNo: line.lineNo,
        text: line.raw.slice(line.indent).trimEnd(),
        colOffset: line.indent + 1,
      });
      this.cursor++;
    }

    let lineId: string | undefined;
    let lineIdSpan: SourceSpan | undefined;
    let voice: string | undefined;
    let voiceSpan: SourceSpan | undefined;

    // Extract trailing `#id:` / `#voice:` from the last text line (or first line if header-only)
    if (textLines.length > 0) {
      const last = textLines[textLines.length - 1]!;
      const tags = extractTrailingTags(last.text, last.lineNo, last.colOffset);
      last.text = tags.cleanedText.trimEnd();
      lineId = tags.lineId;
      lineIdSpan = tags.lineIdSpan;
      voice = tags.voice;
      voiceSpan = tags.voiceSpan;
    }

    const rawText = textLines.map((l) => l.text).join('\n');
    const markup = parseInlineMarkup(rawText);

    const lineStarts = textLines.map(({ lineNo, colOffset }) => ({ line: lineNo, column: colOffset }));
    this.reportMarkupProblems(markup, lineStarts);

    // Parse attached indented `!cueName` blocks directly below the utterance
    const cues: CueBlockNode[] = [];
    while (this.cursor < this.lines.length) {
      const line = this.lines[this.cursor]!;
      if (line.isBlank || line.isComment) break;
      if (line.indent > utteranceIndent && line.trimmed.startsWith('!')) {
        cues.push(this.parseCueBlock());
      } else {
        break;
      }
    }

    const lastTextLine =
      textLines.length > 0 ? textLines[textLines.length - 1]!.lineNo : firstLine.lineNo;
    let endLine = lastTextLine;
    let endColumn =
      textLines.length > 0
        ? textLines[textLines.length - 1]!.colOffset + textLines[textLines.length - 1]!.text.length
        : colStart + firstLine.trimmed.length;

    if (cues.length > 0) {
      const lastCue = cues[cues.length - 1]!;
      endLine = lastCue.span.endLine;
      endColumn = lastCue.span.endColumn;
    }

    return {
      kind: 'Utterance',
      ...(speaker !== undefined ? { speaker, speakerSpan } : {}),
      ...(face !== undefined ? { face, faceSpan } : {}),
      ...(displayName !== undefined ? { displayName } : {}),
      rawText,
      lineStarts,
      markup,
      ...(lineId !== undefined ? { lineId, lineIdSpan } : {}),
      ...(voice !== undefined ? { voice, voiceSpan } : {}),
      cues,
      lastTextLine,
      span: makeSpan(firstLine.lineNo, colStart, endLine, endColumn),
    };
  }

  private parseCueBlock(): CueBlockNode {
    const line = this.lines[this.cursor]!;
    const cueIndent = line.indent;
    const colStart = cueIndent + 1;
    const clean = stripInlineComment(line.trimmed);
    const name = clean.slice(1).trim();
    const nameSpan = makeSpan(line.lineNo, colStart + 1, line.lineNo, colStart + 1 + name.length);

    if (!SIMPLE_IDENT_RE.test(name)) {
      this.diagnostics.push({
        line: line.lineNo,
        column: colStart,
        endLine: line.lineNo,
        endColumn: colStart + clean.length,
        severity: 'error',
        code: 'invalid-cue-name',
        message: `Invalid cue block name "!${name}"`,
      });
    }

    this.cursor++;
    const body = this.parseIndentedBlock(cueIndent);
    const endLine = body.length > 0 ? body[body.length - 1]!.span.endLine : line.lineNo;
    const endColumn =
      body.length > 0 ? body[body.length - 1]!.span.endColumn : colStart + line.trimmed.length;

    return {
      kind: 'CueBlock',
      name,
      nameSpan,
      body,
      span: makeSpan(line.lineNo, colStart, endLine, endColumn),
    };
  }
}

/**
 * Parses a `.pbtalk` prose-first dialogue script into a fault-tolerant AST with diagnostics.
 */
export function parsePbtalk(source: string): PbtalkDocument {
  return new PbtalkParser(source).parse();
}

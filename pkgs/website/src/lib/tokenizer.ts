export type CodeLanguage = 'ts' | 'tsx' | 'pbtalk' | 'bash' | 'json' | 'text';

export type TokenKind =
  | 'plain'
  | 'comment'
  | 'keyword'
  | 'type'
  | 'string'
  | 'number'
  | 'directive'
  | 'tag'
  | 'attr'
  | 'meta'
  | 'punct';

export interface Token {
  readonly kind: TokenKind;
  readonly text: string;
}

const TS_KEYWORDS = new Set([
  'as',
  'async',
  'await',
  'break',
  'case',
  'catch',
  'const',
  'continue',
  'default',
  'else',
  'export',
  'extends',
  'false',
  'finally',
  'for',
  'from',
  'function',
  'if',
  'implements',
  'import',
  'in',
  'interface',
  'let',
  'new',
  'null',
  'of',
  'readonly',
  'return',
  'switch',
  'throw',
  'true',
  'try',
  'type',
  'typeof',
  'undefined',
  'void',
  'while',
]);

const TS_BUILTIN_TYPES = new Set([
  'ArrayBuffer',
  'Float32Array',
  'Int32Array',
  'Uint8Array',
  'Uint16Array',
  'Uint32Array',
  'BigInt',
  'EntityId',
  'AssetId',
  'WorldStore',
  'Resource',
  'Table',
  'RigidBody',
  'CapsuleCollider',
  'Transform',
  'Vec3',
  'Mat4',
  'boolean',
  'number',
  'string',
  'unknown',
  'never',
]);

function pushToken(out: Token[], kind: TokenKind, text: string): void {
  if (!text) return;
  const prev = out[out.length - 1];
  if (prev && prev.kind === kind) {
    out[out.length - 1] = { kind, text: prev.text + text };
  } else {
    out.push({ kind, text });
  }
}

function tokenizeTsLine(line: string, isTsx: boolean): Token[] {
  const out: Token[] = [];
  let i = 0;
  const len = line.length;

  while (i < len) {
    const ch = line[i]!;

    if (ch === '/' && line[i + 1] === '/') {
      pushToken(out, 'comment', line.slice(i));
      break;
    }

    if (ch === '/' && line[i + 1] === '*') {
      const end = line.indexOf('*/', i + 2);
      const stop = end === -1 ? len : end + 2;
      pushToken(out, 'comment', line.slice(i, stop));
      i = stop;
      continue;
    }

    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      let j = i + 1;
      while (j < len) {
        if (line[j] === '\\' && j + 1 < len) {
          j += 2;
          continue;
        }
        if (line[j] === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      pushToken(out, 'string', line.slice(i, j));
      i = j;
      continue;
    }

    if (isTsx && ch === '<') {
      const tagMatch = /^<\/?([A-Za-z][A-Za-z0-9_]*)/.exec(line.slice(i));
      if (tagMatch) {
        const prefix = line[i + 1] === '/' ? '</' : '<';
        pushToken(out, 'punct', prefix);
        pushToken(out, 'tag', tagMatch[1]!);
        i += tagMatch[0].length;
        continue;
      }
    }

    if (/[0-9]/.test(ch) && (i === 0 || !/[A-Za-z0-9_$]/.test(line[i - 1]!))) {
      const numMatch = /^(?:0x[0-9a-fA-F_]+|[0-9][0-9_]*(?:\.[0-9_]+)?n?)/.exec(line.slice(i));
      if (numMatch) {
        pushToken(out, 'number', numMatch[0]);
        i += numMatch[0].length;
        continue;
      }
    }

    if (/[A-Za-z_$]/.test(ch)) {
      const idMatch = /^[A-Za-z0-9_$]+/.exec(line.slice(i));
      if (idMatch) {
        const word = idMatch[0];
        if (TS_KEYWORDS.has(word)) {
          pushToken(out, 'keyword', word);
        } else if (
          TS_BUILTIN_TYPES.has(word) ||
          (/^[A-Z][A-Za-z0-9_]*$/.test(word) && word.length > 1)
        ) {
          pushToken(out, 'type', word);
        } else {
          pushToken(out, 'plain', word);
        }
        i += word.length;
        continue;
      }
    }

    if (/[{}()[\].,:;?+\-*/=<>!&|]/.test(ch)) {
      pushToken(out, 'punct', ch);
      i += 1;
      continue;
    }

    pushToken(out, 'plain', ch);
    i += 1;
  }

  return out;
}

function tokenizePbtalkArgs(rest: string, out: Token[]): void {
  let i = 0;
  const len = rest.length;
  while (i < len) {
    const ch = rest[i]!;
    if (ch === '"' || ch === "'") {
      let j = i + 1;
      while (j < len && rest[j] !== ch) {
        if (rest[j] === '\\' && j + 1 < len) j += 2;
        else j += 1;
      }
      if (j < len) j += 1;
      pushToken(out, 'string', rest.slice(i, j));
      i = j;
      continue;
    }

    const kvMatch = /^([A-Za-z_][A-Za-z0-9_]*)(=)/.exec(rest.slice(i));
    if (kvMatch) {
      pushToken(out, 'attr', kvMatch[1]!);
      pushToken(out, 'punct', kvMatch[2]!);
      i += kvMatch[0].length;
      continue;
    }

    const numMatch = /^-?[0-9]+(?:\.[0-9]+)?/.exec(rest.slice(i));
    if (numMatch && (i === 0 || /[\s=,(]/.test(rest[i - 1]!))) {
      pushToken(out, 'number', numMatch[0]);
      i += numMatch[0].length;
      continue;
    }

    if (/[(),=]/.test(ch)) {
      pushToken(out, 'punct', ch);
      i += 1;
      continue;
    }

    pushToken(out, 'plain', ch);
    i += 1;
  }
}

function tokenizePbtalkProse(text: string, out: Token[]): void {
  const metaMatch = /(\s+#(?:id|voice):[^\s]+)+$/.exec(text);
  const body = metaMatch ? text.slice(0, metaMatch.index) : text;
  const metaTail = metaMatch ? metaMatch[0] : '';

  let i = 0;
  while (i < body.length) {
    if (body[i] === '[') {
      const close = body.indexOf(']', i + 1);
      if (close !== -1) {
        const inner = body.slice(i, close + 1);
        const kind: TokenKind = inner.startsWith('[!') ? 'directive' : 'tag';
        pushToken(out, kind, inner);
        i = close + 1;
        continue;
      }
    }
    pushToken(out, 'plain', body[i]!);
    i += 1;
  }

  if (metaTail) {
    pushToken(out, 'meta', metaTail);
  }
}

function tokenizePbtalkLine(line: string): Token[] {
  const out: Token[] = [];
  const trimmed = line.trimStart();
  const indent = line.slice(0, line.length - trimmed.length);
  if (indent) pushToken(out, 'plain', indent);

  if (!trimmed) return out;

  if (trimmed.startsWith('//')) {
    pushToken(out, 'comment', trimmed);
    return out;
  }

  if (trimmed === '---') {
    pushToken(out, 'punct', '---');
    return out;
  }

  if (trimmed.startsWith('@')) {
    const dirMatch = /^(@[A-Za-z_][A-Za-z0-9_.]*)/.exec(trimmed);
    if (dirMatch) {
      pushToken(out, 'directive', dirMatch[1]!);
      tokenizePbtalkArgs(trimmed.slice(dirMatch[1]!.length), out);
      return out;
    }
  }

  if (trimmed.startsWith('!')) {
    const cueMatch = /^(![A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed);
    if (cueMatch) {
      pushToken(out, 'directive', cueMatch[1]!);
      pushToken(out, 'plain', trimmed.slice(cueMatch[1]!.length));
      return out;
    }
  }

  if (trimmed.startsWith('>')) {
    pushToken(out, 'keyword', '>');
    tokenizePbtalkProse(trimmed.slice(1), out);
    return out;
  }

  // Speaker header: maya(shy) "???": or maya(calm):
  const speakerMatch = /^([^\s:()"]+)(?:\(([^)]+)\))?(?:\s+("[^"]+"))?:\s*$/.exec(trimmed);
  if (speakerMatch) {
    pushToken(out, 'type', speakerMatch[1]!);
    if (speakerMatch[2]) {
      pushToken(out, 'punct', '(');
      pushToken(out, 'attr', speakerMatch[2]);
      pushToken(out, 'punct', ')');
    }
    if (speakerMatch[3]) {
      pushToken(out, 'plain', ' ');
      pushToken(out, 'string', speakerMatch[3]);
    }
    pushToken(out, 'punct', ':');
    return out;
  }

  tokenizePbtalkProse(trimmed, out);
  return out;
}

function tokenizeBashLine(line: string): Token[] {
  const out: Token[] = [];
  const trimmed = line.trimStart();
  const indent = line.slice(0, line.length - trimmed.length);
  if (indent) pushToken(out, 'plain', indent);
  if (!trimmed) return out;

  if (trimmed.startsWith('#')) {
    pushToken(out, 'comment', trimmed);
    return out;
  }

  const parts = trimmed.split(/(\s+)/);
  let sawCmd = false;
  for (const part of parts) {
    if (!part) continue;
    if (/^\s+$/.test(part)) {
      pushToken(out, 'plain', part);
      continue;
    }
    if (part === '$' && !sawCmd) {
      pushToken(out, 'punct', part);
      continue;
    }
    if (!sawCmd) {
      pushToken(out, 'keyword', part);
      sawCmd = true;
      continue;
    }
    if (part.startsWith('--') || part.startsWith('-')) {
      pushToken(out, 'attr', part);
    } else if (part.startsWith('"') || part.startsWith("'")) {
      pushToken(out, 'string', part);
    } else if (/^[0-9]+(?:\.[0-9]+)?(?:KB|MB|ms|Hz)?$/.test(part)) {
      pushToken(out, 'number', part);
    } else {
      pushToken(out, 'plain', part);
    }
  }
  return out;
}

function tokenizeJsonLine(line: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < line.length) {
    const ch = line[i]!;
    if (ch === '"') {
      let j = i + 1;
      while (j < line.length && line[j] !== '"') {
        if (line[j] === '\\' && j + 1 < line.length) j += 2;
        else j += 1;
      }
      if (j < line.length) j += 1;
      const str = line.slice(i, j);
      const after = line.slice(j).trimStart();
      pushToken(out, after.startsWith(':') ? 'attr' : 'string', str);
      i = j;
      continue;
    }
    if (/[0-9-]/.test(ch)) {
      const m = /^-?[0-9]+(?:\.[0-9]+)?/.exec(line.slice(i));
      if (m) {
        pushToken(out, 'number', m[0]);
        i += m[0].length;
        continue;
      }
    }
    const kw = /^(?:true|false|null)\b/.exec(line.slice(i));
    if (kw) {
      pushToken(out, 'keyword', kw[0]);
      i += kw[0].length;
      continue;
    }
    if (/[{}[\]:,]/.test(ch)) {
      pushToken(out, 'punct', ch);
      i += 1;
      continue;
    }
    pushToken(out, 'plain', ch);
    i += 1;
  }
  return out;
}

/**
 * Deterministically tokenizes source code into line-indexed token arrays.
 * Preserves exact input characters across all tokens.
 */
export function tokenizeCode(code: string, language: CodeLanguage): Token[][] {
  const lines = code.split('\n');
  return lines.map((line) => {
    switch (language) {
      case 'ts':
        return tokenizeTsLine(line, false);
      case 'tsx':
        return tokenizeTsLine(line, true);
      case 'pbtalk':
        return tokenizePbtalkLine(line);
      case 'bash':
        return tokenizeBashLine(line);
      case 'json':
        return tokenizeJsonLine(line);
      case 'text':
        return line ? [{ kind: 'plain', text: line }] : [];
    }
  });
}

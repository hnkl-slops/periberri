export interface FtlEntry {
  id: string;
  value: string;
  comment?: string;
}

export interface FtlDiagnostic {
  line: number;
  message: string;
}

export interface FtlDocument {
  entries: FtlEntry[];
  map: Map<string, string>;
  diagnostics: FtlDiagnostic[];
}

/**
 * Extracts all Project Fluent `{ $var }` placeable variable names in sorted unique order.
 */
export function extractPlaceables(text: string): string[] {
  const vars = new Set<string>();
  const re = /\{\s*\$([A-Za-z_][A-Za-z0-9_-]*)\s*\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    vars.add(m[1]!);
  }
  return Array.from(vars).sort();
}

/**
 * Parses a Project Fluent (`.ftl`) translation file supporting comments, `id = value`,
 * indented multiline blocks, and `{ $var }` placeables.
 */
export function parseFtl(source: string): FtlDocument {
  const lines = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const entries: FtlEntry[] = [];
  const map = new Map<string, string>();
  const diagnostics: FtlDiagnostic[] = [];

  let pendingComments: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i]!;
    const trimmed = raw.trim();

    if (trimmed.length === 0) {
      pendingComments = [];
      i++;
      continue;
    }

    if (trimmed.startsWith('#')) {
      const commentText = trimmed.replace(/^#{1,3}\s?/, '');
      pendingComments.push(commentText);
      i++;
      continue;
    }

    const eqIdx = raw.indexOf('=');
    if (eqIdx === -1) {
      diagnostics.push({
        line: i + 1,
        message: `Expected "id = value" entry in .ftl, got "${trimmed}"`,
      });
      pendingComments = [];
      i++;
      continue;
    }

    const id = raw.slice(0, eqIdx).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(id)) {
      diagnostics.push({
        line: i + 1,
        message: `Invalid Fluent message identifier "${id}"`,
      });
      pendingComments = [];
      i++;
      continue;
    }

    const firstLineVal = raw.slice(eqIdx + 1).replace(/^\s?/, '');
    const valueLines: string[] = [];
    if (firstLineVal.length > 0) {
      valueLines.push(firstLineVal);
    }
    i++;

    // Gather indented continuation lines
    const continuationRaw: string[] = [];
    while (i < lines.length) {
      const nextLine = lines[i]!;
      if (nextLine.trim().length === 0) {
        // Blank line might be inside a multiline block if followed by an indented line
        let look = i + 1;
        while (look < lines.length && lines[look]!.trim().length === 0) look++;
        if (look < lines.length && /^[ \t]+/.test(lines[look]!) && !lines[look]!.trim().startsWith('#')) {
          continuationRaw.push('');
          i++;
          continue;
        }
        break;
      }
      if (/^[ \t]+/.test(nextLine)) {
        continuationRaw.push(nextLine);
        i++;
      } else {
        break;
      }
    }

    if (continuationRaw.length > 0) {
      // Dedent continuation lines by their common leading space count per Fluent spec
      let minIndent = Number.POSITIVE_INFINITY;
      for (const cl of continuationRaw) {
        if (cl.trim().length === 0) continue;
        const m = /^[ ]*/.exec(cl);
        const spaces = m ? m[0].length : 0;
        if (spaces < minIndent) minIndent = spaces;
      }
      if (!Number.isFinite(minIndent)) minIndent = 0;
      for (const cl of continuationRaw) {
        valueLines.push(cl.length >= minIndent ? cl.slice(minIndent) : cl.trimStart());
      }
    }

    const value = valueLines.join('\n').trimEnd();
    const comment = pendingComments.length > 0 ? pendingComments.join('\n') : undefined;
    pendingComments = [];

    entries.push({
      id,
      value,
      ...(comment !== undefined ? { comment } : {}),
    });
    map.set(id, value);
  }

  return { entries, map, diagnostics };
}

/**
 * Serializes entries into clean, deterministic Project Fluent (`.ftl`) format.
 */
export function serializeFtl(entries: readonly FtlEntry[], headerComment?: string): string {
  const out: string[] = [];
  if (headerComment) {
    for (const line of headerComment.split('\n')) {
      out.push(`### ${line}`);
    }
    out.push('');
  }

  for (const entry of entries) {
    if (entry.comment) {
      for (const cline of entry.comment.split('\n')) {
        out.push(`# ${cline}`);
      }
    }
    const normalizedVal = entry.value.replace(/\r\n/g, '\n');
    if (normalizedVal.includes('\n')) {
      out.push(`${entry.id} =`);
      for (const vline of normalizedVal.split('\n')) {
        out.push(vline.length > 0 ? `    ${vline}` : '');
      }
    } else {
      out.push(`${entry.id} = ${normalizedVal}`);
    }
    out.push('');
  }

  return out.join('\n');
}

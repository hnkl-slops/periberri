import { fnv1a32 } from '@periberri/asset';
import { parseInlineMarkup, type ExtractedLine } from '@periberri/dialogue';
import { extractPlaceables } from './ftl.ts';

export const CSV_COLUMNS = [
  'id',
  'file',
  'scene',
  'speaker',
  'context',
  'source',
  'target',
  'status',
  'voice_file',
  'cues',
] as const;

export type TranslationStatus = 'new' | 'changed' | 'ok';

export interface ExportCsvOptions {
  mode: 'all' | 'diff';
  existingTarget?: ReadonlyMap<string, string>;
  previousSourceHashes?: ReadonlyMap<string, string> | Record<string, string>;
  /** Include UTF-8 BOM `\uFEFF` for Excel compatibility (defaults to true) */
  bom?: boolean;
  contextMap?: ReadonlyMap<string, string>;
  voiceResolver?: (line: ExtractedLine) => string;
}

export interface ExportCsvResult {
  csv: string;
  rowCount: number;
  sourceHashes: Record<string, string>;
}

export interface CsvValidationIssue {
  row: number;
  id: string;
  severity: 'error' | 'warning';
  code:
    | 'missing-cue'
    | 'extra-cue'
    | 'missing-placeable'
    | 'extra-placeable'
    | 'markup-error'
    | 'max-length'
    | 'unknown-id';
  message: string;
}

export interface ImportCsvOptions {
  sourceLines: readonly ExtractedLine[];
  existingTarget?: ReadonlyMap<string, string>;
  /** Emit warning if translated plain text exceeds this character length */
  maxLength?: number;
  /** If true, rows with errors are skipped instead of written into `merged` (default: true) */
  rejectErrorRows?: boolean;
}

export interface ImportCsvResult {
  merged: Map<string, string>;
  updatedCount: number;
  preservedCount: number;
  issues: CsvValidationIssue[];
  hasErrors: boolean;
}

function hashSourceText(text: string): string {
  return fnv1a32(text).toString(16).padStart(8, '0');
}

function escapeCsvField(value: string): string {
  if (
    value.includes(',') ||
    value.includes('"') ||
    value.includes('\n') ||
    value.includes('\r')
  ) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

/**
 * RFC 4180 compliant CSV parser handling UTF-8 BOM, quoted fields, escaped quotes `""`,
 * and embedded `\n` / `\r\n` newlines inside quoted cells.
 */
export function parseCsvRows(csvText: string): string[][] {
  const input = csvText.startsWith('\uFEFF') ? csvText.slice(1) : csvText;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;

  while (i < input.length) {
    const ch = input[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < input.length && input[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i++;
        }
      } else {
        field += ch;
        i++;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      i++;
      continue;
    }

    if (ch === ',') {
      row.push(field);
      field = '';
      i++;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      row.push(field);
      field = '';
      if (ch === '\r' && i + 1 < input.length && input[i + 1] === '\n') {
        i += 2;
      } else {
        i++;
      }
      if (row.length > 1 || (row.length === 1 && row[0] !== '')) {
        rows.push(row);
      }
      row = [];
      continue;
    }

    field += ch;
    i++;
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    if (row.length > 1 || (row.length === 1 && row[0] !== '')) {
      rows.push(row);
    }
  }

  return rows;
}

/**
 * Exports extracted scenario lines to RFC 4180 CSV (with optional UTF-8 BOM).
 * Columns: `id,file,scene,speaker,context,source,target,status,voice_file,cues`.
 * When `mode === 'diff'`, exports only `new` or `changed` rows based on source FNV-1a hash.
 */
export function exportTranslationCsv(
  lines: readonly ExtractedLine[],
  options: ExportCsvOptions,
): ExportCsvResult {
  const prevHashes =
    options.previousSourceHashes instanceof Map
      ? options.previousSourceHashes
      : new Map(Object.entries(options.previousSourceHashes ?? {}));

  const sourceHashes: Record<string, string> = {};
  const outputLines: string[] = [CSV_COLUMNS.join(',')];
  let rowCount = 0;

  for (const line of lines) {
    const currentHash = hashSourceText(line.text);
    sourceHashes[line.id] = currentHash;

    const existing = options.existingTarget?.get(line.id);
    const prevHash = prevHashes.get(line.id);

    let status: TranslationStatus;
    if (existing === undefined || existing.length === 0) {
      status = 'new';
    } else if (prevHash !== undefined && prevHash !== currentHash) {
      status = 'changed';
    } else {
      status = 'ok';
    }

    if (options.mode === 'diff' && status === 'ok') {
      continue;
    }

    const voiceFile =
      options.voiceResolver?.(line) ??
      (line.voice === 'none'
        ? ''
        : line.voice !== undefined
          ? line.voice
          : line.kind === 'utterance'
            ? `${line.id}.ogg`
            : '');

    const rowValues = [
      line.id,
      line.file ?? '',
      line.scene,
      line.speaker ?? '',
      options.contextMap?.get(line.id) ?? line.kind,
      line.text,
      existing ?? '',
      status,
      voiceFile,
      line.cues.join(' '),
    ];

    outputLines.push(rowValues.map(escapeCsvField).join(','));
    rowCount++;
  }

  const body = outputLines.join('\r\n') + '\r\n';
  const bom = options.bom !== false ? '\uFEFF' : '';
  return {
    csv: bom + body,
    rowCount,
    sourceHashes,
  };
}

/**
 * Safely imports a translation CSV into an existing target locale map, validating:
 * - Missing or extra `[!cue]` tags vs source line
 * - Missing or extra `{ $var }` Fluent placeables vs source line
 * - Unclosed or mismatched inline markup (`[ruby]`, `[em]`, `[tcy]`, `[color]`, `[speed]`)
 * - Optional max plain-text length warning
 */
export function importTranslationCsv(
  csvText: string,
  options: ImportCsvOptions,
): ImportCsvResult {
  const rows = parseCsvRows(csvText);
  const merged = new Map<string, string>(options.existingTarget);
  const issues: CsvValidationIssue[] = [];
  const sourceById = new Map<string, ExtractedLine>();
  for (const line of options.sourceLines) {
    sourceById.set(line.id, line);
  }

  if (rows.length === 0) {
    return {
      merged,
      updatedCount: 0,
      preservedCount: merged.size,
      issues,
      hasErrors: false,
    };
  }

  const header = rows[0]!.map((h) => h.trim().toLowerCase());
  const idIdx = header.indexOf('id');
  const targetIdx = header.indexOf('target');
  if (idIdx === -1 || targetIdx === -1) {
    throw new Error('Invalid translation CSV: missing required "id" or "target" column');
  }

  const rejectErrorRows = options.rejectErrorRows !== false;
  let updatedCount = 0;
  let preservedCount = 0;

  for (let r = 1; r < rows.length; r++) {
    const cols = rows[r]!;
    const rowNum = r + 1;
    const id = (cols[idIdx] ?? '').trim();
    const target = cols[targetIdx] ?? '';

    if (id.length === 0) continue;

    // Preserve existing translation if CSV target cell is left blank
    if (target.length === 0) {
      if (merged.has(id)) preservedCount++;
      continue;
    }

    const sourceLine = sourceById.get(id);
    if (!sourceLine) {
      issues.push({
        row: rowNum,
        id,
        severity: 'warning',
        code: 'unknown-id',
        message: `Row references unknown line ID "${id}"`,
      });
      merged.set(id, target);
      updatedCount++;
      continue;
    }

    let rowHasError = false;

    // 1. Validate inline markup tags (unclosed [ruby]/[em]/[tcy]/[color]/[speed], etc.)
    const targetMarkup = parseInlineMarkup(target);
    for (const diag of targetMarkup.diagnostics) {
      rowHasError = true;
      issues.push({
        row: rowNum,
        id,
        severity: 'error',
        code: 'markup-error',
        message: `Markup error in target: ${diag.message}`,
      });
    }

    // 2. Validate [!cue] tags match source
    const sourceCues = new Set(sourceLine.cues);
    const targetCues = new Set(targetMarkup.cues.map((c) => c.name));
    for (const sc of sourceCues) {
      if (!targetCues.has(sc)) {
        rowHasError = true;
        issues.push({
          row: rowNum,
          id,
          severity: 'error',
          code: 'missing-cue',
          message: `Missing required inline cue "[!${sc}]" in translation`,
        });
      }
    }
    for (const tc of targetCues) {
      if (!sourceCues.has(tc)) {
        rowHasError = true;
        issues.push({
          row: rowNum,
          id,
          severity: 'error',
          code: 'extra-cue',
          message: `Unexpected inline cue "[!${tc}]" not present in source`,
        });
      }
    }

    // 3. Validate Fluent { $var } placeables match source
    const sourceVars = new Set(extractPlaceables(sourceLine.text));
    const targetVars = new Set(extractPlaceables(target));
    for (const sv of sourceVars) {
      if (!targetVars.has(sv)) {
        rowHasError = true;
        issues.push({
          row: rowNum,
          id,
          severity: 'error',
          code: 'missing-placeable',
          message: `Missing Fluent placeable "{ $${sv} }" in translation`,
        });
      }
    }
    for (const tv of targetVars) {
      if (!sourceVars.has(tv)) {
        rowHasError = true;
        issues.push({
          row: rowNum,
          id,
          severity: 'error',
          code: 'extra-placeable',
          message: `Unexpected Fluent placeable "{ $${tv} }" not present in source`,
        });
      }
    }

    // 4. Max-length warning
    if (options.maxLength !== undefined && targetMarkup.plainLength > options.maxLength) {
      issues.push({
        row: rowNum,
        id,
        severity: 'warning',
        code: 'max-length',
        message: `Translated plain text length (${targetMarkup.plainLength}) exceeds maxLength (${options.maxLength})`,
      });
    }

    if (rowHasError && rejectErrorRows) {
      if (merged.has(id)) preservedCount++;
      continue;
    }

    merged.set(id, target);
    updatedCount++;
  }

  return {
    merged,
    updatedCount,
    preservedCount,
    issues,
    hasErrors: issues.some((issue) => issue.severity === 'error'),
  };
}

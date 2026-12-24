import {
  AssetKind,
  buildPak,
  deriveBuildKey,
  hashAssetId,
  normalizeAssetPath,
  type PakInputEntry,
} from '@periberri/asset';
import {
  checkScriptTextTags,
  checkTextTags,
  compilePbtalk,
  encodeLocaleTable,
  parseInlineMarkup,
  parsePbtalk,
  type ExtractedLine,
  type ProcImport,
  type TextTagDeclaration,
} from '@periberri/dialogue';
import {
  generateAssetsGenTs,
  generatePerryBootstrapTs,
  type BuiltAssetEntryMeta,
} from './codegen.ts';
import { parseFtl } from './ftl.ts';
import {
  checkVrmReleasePolicy,
  type VrmCheckResult,
  type VrmReleasePolicy,
} from './vrmCheck.ts';

export interface BuildPbtalkFileInput {
  path: string;
  source: string;
}

/** A Project Fluent (.ftl) file. A language may have several. */
export interface BuildLocaleFileInput {
  path: string;
  locale: string;
  source: string;
}

export interface BuildRawAssetInput {
  logicalPath: string;
  kind: AssetKind;
  data: Uint8Array;
  /** If specified, packed into `lang-<locale>.pak` instead of `boot.pak` */
  locale?: string;
}

export interface BuildProjectManifest {
  name: string;
  defaultLocale: string;
  locales: string[];
  entryScene: string;
  entryScript?: string;
  release?: boolean;
  encryptionKey?: Uint8Array | string;
  vrmPolicy?: VrmReleasePolicy;
  speakerAliases?: Record<string, string>;
}

export interface BuildProjectInput {
  manifest: BuildProjectManifest;
  pbtalkFiles?: readonly BuildPbtalkFileInput[];
  localeFiles?: readonly BuildLocaleFileInput[];
  assets?: readonly BuildRawAssetInput[];
  /** Optional explicit list of registered host procedures */
  hostProcs?: readonly string[];
  /** The tags that `[~name]` may name. Without the list, they are not checked. */
  textTags?: readonly TextTagDeclaration[];
}

export interface BuildDiagnostic {
  severity: 'error' | 'warning';
  code: string;
  file?: string;
  message: string;
}

export interface BuildProjectOutput {
  bootPak: Uint8Array;
  localePaks: Record<string, Uint8Array>;
  assetsGenTs: string;
  bootstrapTs: string;
  extractedLines: ExtractedLine[];
  scenes: string[];
  imports: ProcImport[];
  vrmReports: Record<string, VrmCheckResult>;
  diagnostics: BuildDiagnostic[];
  ok: boolean;
}

/**
 * Builds `.pbtalk` scripts, `.ftl` locale tables, and raw asset buffers into `boot.pak` +
 * `lang-<locale>.pak` binary containers, verifies VRM licensing, and generates `assets.gen.ts` +
 * PerryTS bootstrap code. Asset bytes are packed unconverted. The packs are encrypted only when
 * `manifest.encryptionKey` is set.
 */
export function buildProject(input: BuildProjectInput): BuildProjectOutput {
  const { manifest } = input;
  const diagnostics: BuildDiagnostic[] = [];
  const vrmReports: Record<string, VrmCheckResult> = {};
  const bootEntries: PakInputEntry[] = [];
  const localeEntryBuckets = new Map<string, PakInputEntry[]>();
  const assetMetas: BuiltAssetEntryMeta[] = [];

  for (const loc of manifest.locales) {
    localeEntryBuckets.set(loc, []);
  }
  if (!localeEntryBuckets.has(manifest.defaultLocale)) {
    localeEntryBuckets.set(manifest.defaultLocale, []);
  }

  // Resolve optional 32-byte ChaCha20 encryption key
  let key32: Uint8Array | undefined;
  if (manifest.encryptionKey !== undefined) {
    if (manifest.encryptionKey instanceof Uint8Array) {
      key32 =
        manifest.encryptionKey.length === 32
          ? manifest.encryptionKey
          : deriveBuildKey(manifest.encryptionKey);
    } else {
      key32 = deriveBuildKey(manifest.encryptionKey);
    }
  }

  // 1. Validate & stage raw assets (including VRM license enforcement!)
  for (const asset of input.assets ?? []) {
    const normPath = normalizeAssetPath(asset.logicalPath);
    const isVrm = asset.kind === AssetKind.VrmMeta || normPath.toLowerCase().endsWith('.vrm');
    if (isVrm) {
      try {
        const policy: VrmReleasePolicy = {
          requireRedistribution: manifest.release !== false,
          ...manifest.vrmPolicy,
        };
        const check = checkVrmReleasePolicy(asset.data, policy);
        vrmReports[normPath] = check;
        for (const warn of check.warnings) {
          diagnostics.push({ severity: 'warning', code: 'vrm-license-warning', file: normPath, message: warn });
        }
        if (!check.allowed) {
          for (const v of check.violations) {
            diagnostics.push({ severity: 'error', code: 'vrm-license-violation', file: normPath, message: v });
          }
          continue;
        }
      } catch (err) {
        diagnostics.push({
          severity: 'error',
          code: 'vrm-parse-error',
          file: normPath,
          message: err instanceof Error ? err.message : String(err),
        });
        continue;
      }
    }

    const id = hashAssetId(normPath);
    const pakEntry: PakInputEntry = { id, kind: asset.kind, data: asset.data };
    if (asset.locale !== undefined) {
      let bucket = localeEntryBuckets.get(asset.locale);
      if (!bucket) {
        bucket = [];
        localeEntryBuckets.set(asset.locale, bucket);
      }
      bucket.push(pakEntry);
    } else {
      bootEntries.push(pakEntry);
    }
    assetMetas.push({
      logicalPath: normPath,
      id,
      kind: asset.kind,
      ...(asset.locale !== undefined ? { locale: asset.locale } : {}),
    });
  }

  // 2. Compile `.pbtalk` scripts into `.pbc` bytecode
  const procIdMap = new Map<string, number>();
  let nextProcId = 1;
  for (const hp of input.hostProcs ?? []) {
    if (!procIdMap.has(hp)) {
      procIdMap.set(hp, nextProcId++);
    }
  }

  const allExtractedLines: ExtractedLine[] = [];
  const allScenes: string[] = [];
  const allImportsByName = new Map<string, ProcImport>();
  const seenLineIds = new Set<string>();

  for (const pbtalkFile of input.pbtalkFiles ?? []) {
    const compiled = compilePbtalk(pbtalkFile.source, {
      file: pbtalkFile.path,
      procIds: procIdMap,
      ...(manifest.speakerAliases !== undefined ? { speakerAliases: manifest.speakerAliases } : {}),
    });

    for (const d of compiled.diagnostics) {
      diagnostics.push({
        severity: d.severity,
        code: `pbtalk-${d.code}`,
        file: pbtalkFile.path,
        message: `L${d.line}:${d.column} ${d.message}`,
      });
    }

    if (input.textTags) {
      for (const { span, code, message } of checkScriptTextTags(parsePbtalk(pbtalkFile.source), input.textTags)) {
        diagnostics.push({
          severity: 'warning',
          code,
          file: pbtalkFile.path,
          message: `L${span.line}:${span.column} ${message}`,
        });
      }
    }

    for (const imp of compiled.imports) {
      procIdMap.set(imp.name, imp.procId);
      if (imp.procId >= nextProcId) nextProcId = imp.procId + 1;
      allImportsByName.set(imp.name, imp);
    }

    for (const line of compiled.lines) {
      if (seenLineIds.has(line.id)) {
        diagnostics.push({
          severity: 'error',
          code: 'duplicate-line-id',
          file: pbtalkFile.path,
          message: `Duplicate dialogue line ID "${line.id}"`,
        });
      } else {
        seenLineIds.add(line.id);
      }
      allExtractedLines.push(line);
    }

    allScenes.push(...compiled.scenes);

    const pbcPath = normalizeAssetPath(pbtalkFile.path.replace(/\.pbtalk$/i, '.pbc'));
    const pbcId = hashAssetId(pbcPath);
    bootEntries.push({
      id: pbcId,
      kind: AssetKind.DialoguePbc,
      data: compiled.bytecode,
    });
    assetMetas.push({
      logicalPath: pbcPath,
      id: pbcId,
      kind: AssetKind.DialoguePbc,
    });
  }

  // 3. Build binary `PLLT` locale tables and pack `lang-<locale>.pak`
  const defaultSourceStrings = new Map<string, string>();
  for (const line of allExtractedLines) {
    defaultSourceStrings.set(line.id, line.text);
  }
  // What a language has no translation for is shown in the default one.
  for (const file of input.localeFiles ?? []) {
    if (file.locale !== manifest.defaultLocale) continue;
    for (const [id, text] of parseFtl(file.source).map) defaultSourceStrings.set(id, text);
  }

  const localePaks: Record<string, Uint8Array> = {};
  for (const [locale, bucket] of localeEntryBuckets.entries()) {
    const mergedStrings = new Map<string, string>(defaultSourceStrings);
    const fileByKey = new Map<string, string>();
    for (const file of input.localeFiles ?? []) {
      if (file.locale !== locale) continue;
      const parsed = parseFtl(file.source);
      for (const diag of parsed.diagnostics) {
        diagnostics.push({
          severity: 'error',
          code: 'ftl-parse-error',
          file: file.path,
          message: `L${diag.line} ${diag.message}`,
        });
      }
      for (const [k, v] of parsed.map.entries()) {
        const other = fileByKey.get(k);
        if (other !== undefined) {
          diagnostics.push({
            severity: 'error',
            code: 'duplicate-locale-key',
            file: file.path,
            message: `"${k}" is also in ${other}`,
          });
        }
        const markup = parseInlineMarkup(v);
        for (const { code, message } of [...markup.diagnostics, ...(input.textTags ? checkTextTags(markup, input.textTags) : [])]) {
          diagnostics.push({ severity: 'warning', code, file: file.path, message: `${k}: ${message}` });
        }
        fileByKey.set(k, file.path);
        mergedStrings.set(k, v);
      }
    }

    const localeTableBytes = encodeLocaleTable(mergedStrings);
    const tablePath = 'locale/strings.pllt';
    const tableId = hashAssetId(tablePath);
    bucket.push({
      id: tableId,
      kind: AssetKind.LocaleTable,
      data: localeTableBytes,
    });

    if (locale === manifest.defaultLocale) {
      assetMetas.push({
        logicalPath: tablePath,
        id: tableId,
        kind: AssetKind.LocaleTable,
        locale,
      });
    }

    localePaks[locale] = buildPak(bucket, key32 ? { key: key32 } : undefined);
  }

  // 4. Pack `boot.pak`
  const bootPak = buildPak(bootEntries, key32 ? { key: key32 } : undefined);

  // 5. Generate `assets.gen.ts` & PerryTS bootstrap
  const imports = Array.from(allImportsByName.values()).sort((a, b) => a.procId - b.procId);
  const assetsGenTs = generateAssetsGenTs({
    assets: assetMetas,
    scenes: allScenes,
    lines: allExtractedLines,
    procs: imports,
  });

  const bootstrapTs = generatePerryBootstrapTs({
    projectName: manifest.name,
    defaultLocale: manifest.defaultLocale,
    locales: manifest.locales,
    entryScene: manifest.entryScene,
    ...(manifest.entryScript !== undefined ? { entryScript: manifest.entryScript } : {}),
    encrypted: key32 !== undefined,
    procs: imports,
  });

  return {
    bootPak,
    localePaks,
    assetsGenTs,
    bootstrapTs,
    extractedLines: allExtractedLines,
    scenes: allScenes,
    imports,
    vrmReports,
    diagnostics,
    ok: !diagnostics.some((d) => d.severity === 'error'),
  };
}

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { AssetKind } from '@periberri/asset';
import { decodeScene } from '@periberri/core';
import {
  buildProject,
  type BuildDiagnostic,
  type BuildLocaleFileInput,
  type BuildPbtalkFileInput,
  type BuildProjectInput,
  type BuildProjectOutput,
  type BuildRawAssetInput,
} from './builder.ts';
import { DIALOGUE_SCENES_FILE, generateDialogueScenesDts } from './codegen.ts';
import { FileCache, hashCode, readJson, writeWhole } from './fileCache.ts';
import { isFontFile, readFontInfo } from './fontFile.ts';
import { parseFtl } from './ftl.ts';
import { checkDisplaySettings } from './displaySettings.ts';
import { decodeProjectManifest, MANIFEST_FILE, parseManifestYaml } from './manifest.ts';
import { resolveBuildCacheDir } from './buildCache.ts';
import { parsePipeline, runPipeline } from './pipeline.ts';
import type { ProjectMetadata } from './projectIndex.ts';
import { formatMetadata, isMetadataSource, METADATA_FILE, readProjectMetadata } from './projectMetadata.ts';
import {
  checkPipelineOutputs,
  checkProjectLayout,
  isAssetPath,
  isCheckedText,
  isSandboxPath,
  localeOfPath,
  UI_LAYER_FILE_SUFFIX,
} from './projectLayout.ts';
import { findMissingUiReferences, readUiLayer } from './uiLayerFile.ts';
import type { UiLayer } from './uiParts.ts';
import { parseSceneYaml, SCENE_FILE_SUFFIX } from './sceneYaml.ts';

/** Environment variable that holds the passphrase or seed of the `.pak` encryption key. */
export const PAK_KEY_ENV = 'PERIBERRI_PAK_KEY';

const AUDIO_EXTENSIONS = new Set(['.wav', '.ogg', '.m4a', '.mp3', '.flac']);
/** Fonts that no build reads, since browsers or `native/periberri-gui` lack the format. */
const OTHER_FONT_EXTENSIONS = new Set(['.woff', '.woff2', '.ttc', '.otc']);
const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'target']);

export interface BuildProjectDirOptions {
  projectDir: string;
  /** Where the `.pak` files go. Defaults to `dist/` in the project. */
  outDir?: string;
  /** Where `assets.gen.ts` and `bootstrap.gen.ts` go. Defaults to `.periberri/` in the project. */
  genDir?: string;
  /** Passphrase for encryption. Required for an encrypted build. */
  pakKey?: string;
  /** Defaults to `encryption.enabled` of `periberri.yaml`. */
  encrypt?: boolean;
  /** Release builds reject VRM models that forbid redistribution. Defaults to `true`. */
  release?: boolean;
}

export interface BuildProjectDirResult {
  /** `false` when any diagnostic is an error. */
  ok: boolean;
  /** `null` when the packs of the last build are still right, and were left as they are. */
  output: BuildProjectOutput | null;
  metadata: ProjectMetadata;
  diagnostics: BuildDiagnostic[];
  /** Names of the pipeline steps that ran, leaving out those that were up to date. */
  ranSteps: string[];
  /** Absolute paths written. Without the packs when they were left as they are, and empty when the build failed. */
  written: string[];
}

/** What a build left behind, for the next one to tell whether it has to pack again. */
interface PackRecord {
  /** Digest of everything that the packs and the generated code are made from. */
  readonly inputs: string;
  readonly files: readonly { readonly path: string; readonly size: number; readonly mtimeMs: number }[];
  readonly diagnostics: readonly BuildDiagnostic[];
}

/** The packages whose code makes the packs. In the engine that a Studio carries, this module holds it all. */
const PACKING_CODE = [
  import.meta.filename,
  ...['asset', 'builder', 'dialogue'].flatMap((name) => {
    const dir = path.join(import.meta.dirname, '../..', name, 'src');
    return fs.existsSync(dir) ? fs.readdirSync(dir).filter((file) => file.endsWith('.ts')).sort().map((file) => path.join(dir, file)) : [];
  }),
];

/** The modules that `checkScene` reads a scene with. */
const SCENE_CODE = [
  import.meta.filename,
  ...['sceneYaml.ts', 'yamlText.ts', '../../core/src/decodeScene.ts'].map((file) => path.join(import.meta.dirname, file)),
];

function hashInputs({ assets = [], ...texts }: BuildProjectInput): string {
  const hash = createHash('sha256').update(hashCode(PACKING_CODE)).update(JSON.stringify(texts));
  for (const { logicalPath, data } of assets) hash.update(`\0${logicalPath}\0${data.byteLength}\0`).update(data);
  return hash.digest('hex');
}

/** Whether the files that the record names are there as that build wrote them. */
function areUntouched({ files }: PackRecord): boolean {
  return files.every((file) => {
    const stat = fs.statSync(file.path, { throwIfNoEntry: false });
    return stat?.size === file.size && stat.mtimeMs === file.mtimeMs;
  });
}

/** Lists files under `dir` as sorted forward-slash paths relative to it, leaving out dot files and build output. */
function listFiles(dir: string, prefix = ''): string[] {
  if (!fs.existsSync(dir)) return [];
  const found: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue;
    const rel = `${prefix}${entry.name}`;
    const full = path.join(dir, entry.name);
    const stat = entry.isSymbolicLink() ? fs.statSync(full) : entry;
    if (stat.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) found.push(...listFiles(full, `${rel}/`));
    } else if (stat.isFile()) {
      found.push(rel);
    }
  }
  return found.sort();
}

function assetKindOf(file: string): AssetKind {
  const ext = path.extname(file).toLowerCase();
  if (AUDIO_EXTENSIONS.has(ext)) return AssetKind.Audio;
  // `buildProject` runs its license check on this kind.
  if (ext === '.vrm') return AssetKind.VrmMeta;
  if (isFontFile(file)) return AssetKind.Font;
  return AssetKind.Raw;
}

/** Reports what is wrong with a `.scene.yaml` file, so a broken entry scene shows up at build time. */
function checkScene(content: string, relPath: string): BuildDiagnostic[] {
  let raw: unknown;
  try {
    raw = parseSceneYaml(content);
  } catch (err) {
    return [{ severity: 'error', code: 'scene-syntax', file: relPath, message: String(err) }];
  }
  const id = path.basename(relPath, SCENE_FILE_SUFFIX);
  return decodeScene(raw, id).diagnostics.map((d) => ({
    severity: d.severity,
    code: 'scene-invalid',
    file: relPath,
    message: d.path ? `${d.path}: ${d.message}` : d.message,
  }));
}

/** Reports the texts and procedures that UI layers name and the project does not seem to have, and layers of one name. */
function checkUiLayers(
  layers: readonly { readonly path: string; readonly layer: UiLayer }[],
  { procedures, uiComponents }: ProjectMetadata,
  localeFiles: readonly BuildLocaleFileInput[],
  locales: readonly string[],
): BuildDiagnostic[] {
  if (layers.length === 0) return [];
  const messages = new Map(locales.map((locale) => [locale, new Set<string>()]));
  for (const { locale, source } of localeFiles) for (const id of parseFtl(source).map.keys()) messages.get(locale)!.add(id);
  const names = { procedures: new Set(procedures.map(({ name }) => name)), messages };
  return layers.flatMap(({ path: file, layer }) => {
    const other = uiComponents.find(({ name, path: otherPath }) => name === layer.id && otherPath !== file);
    return [
      ...findMissingUiReferences(layer, names).map(({ at, kind, name, locales: without }): BuildDiagnostic => ({
        severity: 'warning',
        code: 'ui-reference',
        file,
        message: `${at}: ${kind === 'message' ? `There is no text "${name}" in ${without!.join(', ')}.` : `There is no procedure "${name}".`}`,
      })),
      ...(other ? [{ severity: 'warning' as const, code: 'ui-ambiguous', file, message: `${other.path} exports "${layer.id}" too, so scenes cannot tell which one they list.` }] : []),
    ];
  });
}

/** Reports a font that games will not have, or must not be shipped with. */
function checkFont({ logicalPath: file, data }: BuildRawAssetInput): BuildDiagnostic[] {
  const warn = (code: string, message: string): BuildDiagnostic[] => [{ severity: 'warning', code, file, message }];
  if (OTHER_FONT_EXTENSIONS.has(path.extname(file).toLowerCase())) return warn('font-format', 'Games load .ttf and .otf fonts only.');
  if (!isFontFile(file)) return [];
  const info = readFontInfo(data);
  if (!info) return warn('font-unreadable', 'This is not a font, or it has no name.');
  return info.isRestricted ? warn('font-license', `The license of "${info.family}" forbids to ship the font with a game.`) : [];
}

/** Writes what tools and the type checker read about the project, and returns the paths. */
function writeMetadata(genDir: string, metadata: ProjectMetadata): string[] {
  const files: [file: string, text: string][] = [
    [path.join(genDir, METADATA_FILE), formatMetadata(metadata)],
    [path.join(genDir, DIALOGUE_SCENES_FILE), generateDialogueScenesDts(metadata.dialogueScenes.map(({ name }) => name))],
  ];
  for (const [file, text] of files) writeWhole(file, text);
  return files.map(([file]) => file);
}

/**
 * Builds a project folder on disk: runs the steps of its `pipeline`, reads `periberri.yaml` and the scripts, translations
 * and assets of every group under `content/`, then writes the `.pak` files and the generated TypeScript. Asset bytes are
 * packed unconverted, under their path from the project. Nothing is written when the build reports an error. Packs that
 * would come out the same are left as they are. Encrypted ones are always made anew.
 */
export function buildProjectDir(options: BuildProjectDirOptions): BuildProjectDirResult {
  const projectDir = path.resolve(options.projectDir);
  const outDir = path.resolve(options.outDir ?? path.join(projectDir, 'dist'));
  const genDir = path.resolve(options.genDir ?? path.join(projectDir, '.periberri'));
  const manifestYaml = parseManifestYaml(fs.readFileSync(path.join(projectDir, MANIFEST_FILE), 'utf8'));
  const manifest = decodeProjectManifest(manifestYaml);
  const diagnostics: BuildDiagnostic[] = [];

  if (manifest.encryption.keyHex) {
    diagnostics.push({
      severity: 'warning',
      code: 'key-in-manifest',
      file: MANIFEST_FILE,
      message: `encryption.keyHex is ignored. Remove it and pass the key in ${PAK_KEY_ENV}.`,
    });
  }
  for (const problem of checkDisplaySettings(manifestYaml['display'])) {
    diagnostics.push({
      severity: 'warning',
      code: 'display-invalid',
      file: MANIFEST_FILE,
      message: `${problem.path.join('.')}: ${problem.message}`,
    });
  }
  const encrypt = options.encrypt ?? manifest.encryption.enabled;
  if (encrypt && !options.pakKey) {
    throw new Error(`${MANIFEST_FILE} enables encryption, but no key was given. Set ${PAK_KEY_ENV}.`);
  }
  const cacheDir = resolveBuildCacheDir(projectDir, manifest);
  const entryScenePath = path.join(projectDir, manifest.entryScene);
  if (manifest.entryScene && !fs.existsSync(entryScenePath)) {
    diagnostics.push({
      severity: 'warning',
      code: 'missing-entry-scene',
      file: MANIFEST_FILE,
      message: `entryScene "${manifest.entryScene}" does not exist.`,
    });
  } else if (manifest.entryScene.endsWith(SCENE_FILE_SUFFIX)) {
    const content = fs.readFileSync(entryScenePath, 'utf8');
    const checks = new FileCache<BuildDiagnostic[]>(path.join(cacheDir, 'files/scene-checks.json'), SCENE_CODE);
    diagnostics.push(...checks.get(manifest.entryScene, content, () => checkScene(content, manifest.entryScene)));
    checks.save();
  }

  diagnostics.push(...checkPipelineOutputs(parsePipeline(manifest.pipeline)));
  const ranSteps = runPipeline(projectDir, manifest.pipeline, path.join(cacheDir, 'pipeline'));

  const files = listFiles(projectDir).filter((file) => !isSandboxPath(file));
  const readText = (file: string) => fs.readFileSync(path.join(projectDir, file), 'utf8');
  diagnostics.push(
    ...checkProjectLayout(
      files.map((file) => (isCheckedText(file) ? { path: file, content: readText(file) } : { path: file })),
      manifest,
      [],
    ),
  );

  const metadata = readProjectMetadata(
    files.filter(isMetadataSource).map((file) => ({ path: file, content: readText(file) })),
    cacheDir,
  );

  const pbtalkFiles: BuildPbtalkFileInput[] = files
    .filter((file) => file.endsWith('.pbtalk'))
    .map((file) => ({ path: file, source: readText(file) }));
  const localeFiles: BuildLocaleFileInput[] = files.flatMap((file) => {
    const locale = localeOfPath(file);
    return locale !== null && manifest.locales.includes(locale) ? [{ path: file, locale, source: readText(file) }] : [];
  });
  diagnostics.push(
    ...checkUiLayers(
      files.filter((file) => file.endsWith(UI_LAYER_FILE_SUFFIX)).flatMap((file) => {
        const layer = readUiLayer(readText(file));
        return layer ? [{ path: file, layer }] : [];
      }),
      metadata,
      localeFiles,
      manifest.locales,
    ),
  );
  const assets: BuildRawAssetInput[] = files.filter(isAssetPath).map((file) => ({
    logicalPath: file,
    kind: assetKindOf(file),
    data: fs.readFileSync(path.join(projectDir, file)),
  }));
  diagnostics.push(...assets.flatMap(checkFont));

  const entryScript = manifest.entryScript
    ? path.relative(genDir, path.join(projectDir, manifest.entryScript)).replaceAll(path.sep, '/')
    : undefined;

  const input: BuildProjectInput = {
    manifest: {
      name: manifest.name || path.basename(projectDir),
      defaultLocale: manifest.defaultLocale,
      locales: manifest.locales,
      entryScene: manifest.entryScene,
      release: options.release ?? true,
      ...(entryScript !== undefined ? { entryScript } : {}),
      ...(encrypt ? { encryptionKey: options.pakKey } : {}),
      speakerAliases: manifest.speakerAliases,
    },
    pbtalkFiles,
    localeFiles,
    // Without the places, so that moving a declaration does not make the packs anew.
    textTags: metadata.textTags.map(({ name, args }) => ({ name, args: args.map(({ key, defaultValue }) => ({ key, defaultValue })) })),
    assets,
  };
  const recordFile = path.join(cacheDir, 'packs', `${createHash('sha256').update(`${outDir}\0${genDir}`).digest('hex').slice(0, 16)}.json`);
  const inputs = encrypt ? null : hashInputs(input);
  const record = readJson<PackRecord>(recordFile);
  if (record && record.inputs === inputs && areUntouched(record)) {
    diagnostics.push(...record.diagnostics);
    const ok = !diagnostics.some(({ severity }) => severity === 'error');
    const written = ok ? writeMetadata(genDir, metadata) : [];
    return { ok, output: null, metadata, diagnostics, ranSteps, written };
  }

  const output = buildProject(input);
  diagnostics.push(...output.diagnostics);
  const ok = !diagnostics.some(({ severity }) => severity === 'error');
  if (!ok) return { ok, output, metadata, diagnostics, ranSteps, written: [] };

  const outputFiles: [file: string, data: Uint8Array | string][] = [
    [path.join(outDir, 'boot.pak'), output.bootPak],
    ...Object.entries(output.localePaks).map(([locale, pak]): [string, Uint8Array] => [
      path.join(outDir, `lang-${locale}.pak`),
      pak,
    ]),
    [path.join(genDir, 'assets.gen.ts'), output.assetsGenTs],
    [path.join(genDir, 'bootstrap.gen.ts'), output.bootstrapTs],
  ];
  for (const [file, data] of outputFiles) writeWhole(file, data);
  if (inputs !== null) {
    const written = outputFiles.map(([file]) => {
      const { size, mtimeMs } = fs.statSync(file);
      return { path: file, size, mtimeMs };
    });
    writeWhole(recordFile, JSON.stringify({ inputs, files: written, diagnostics: output.diagnostics } satisfies PackRecord));
  }
  return { ok, output, metadata, diagnostics, ranSteps, written: [...outputFiles.map(([file]) => file), ...writeMetadata(genDir, metadata)] };
}

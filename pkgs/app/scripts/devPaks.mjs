import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { resolveBuildCacheDir } from '../../builder/src/buildCache.ts';
import { readJson, writeWhole } from '../../builder/src/fileCache.ts';
import { MANIFEST_FILE, decodeProjectManifest, parseManifestYaml } from '../../builder/src/manifest.ts';
import { parsePipeline } from '../../builder/src/pipeline.ts';

const pkgsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BUILD_SCRIPT = path.join(pkgsDir, 'builder/scripts/buildProject.mjs');
/** The code that decides how the packs come out. In the engine that a Studio carries, the script holds it all. */
const BUILD_CODE = [BUILD_SCRIPT, ...['asset', 'builder', 'core', 'dialogue'].map((name) => path.join(pkgsDir, name, 'src'))];
/** Folders that hold no sources of a project. */
const SKIPPED_DIRS = new Set(['node_modules', '.periberri', '.periberri-studio', 'dist', 'target', '.git']);
/** What a build writes into `.periberri/`. */
const GENERATED_FILES = ['assets.gen.ts', 'bootstrap.gen.ts', 'dialogueScenes.gen.d.ts', 'metadata.json'];

/** Adds the files at `target` and below it to `stamps`, each with what changes whenever the file is written. */
function addStamps(stamps, target) {
  const stat = fs.statSync(target, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) {
    stamps[target] = stat ? [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs] : null;
    return;
  }
  for (const name of fs.readdirSync(target)) if (!SKIPPED_DIRS.has(name)) addStamps(stamps, path.join(target, name));
}

/** Digest of the state on disk of everything that a build of the project reads. */
function digestSources(projectDir, pipeline) {
  const stamps = {};
  for (const target of [projectDir, ...BUILD_CODE]) addStamps(stamps, target);
  // Steps may also read and write outside the folders above.
  for (const { run, inputs, outputs } of parsePipeline(pipeline)) {
    for (const file of [run, ...outputs, ...fs.globSync(inputs, { cwd: projectDir })]) addStamps(stamps, path.resolve(projectDir, file));
  }
  return createHash('sha256').update(JSON.stringify(stamps)).digest('hex');
}

/** Digest of the state on disk of what a build of the project wrote. */
function digestOutputs(projectDir, outDir) {
  const stamps = {};
  for (const target of [outDir, ...GENERATED_FILES.map((file) => path.join(projectDir, '.periberri', file))]) addStamps(stamps, target);
  return createHash('sha256').update(JSON.stringify(stamps)).digest('hex');
}

/**
 * Packs the project into `outDir` for a preview, unencrypted, after running the steps of its pipeline that are out of
 * date. `dist/` stays as the last build left it. Throws with the messages of the build when it fails. Does nothing while
 * no file was written since the last time.
 */
export async function buildDevPaks(projectDir, outDir) {
  const manifest = decodeProjectManifest(parseManifestYaml(fs.readFileSync(path.join(projectDir, MANIFEST_FILE), 'utf8')));
  const recordFile = path.join(
    resolveBuildCacheDir(projectDir, manifest),
    'dev-packs',
    `${createHash('sha256').update(outDir).digest('hex').slice(0, 16)}.json`,
  );
  // Taken before the build, so that a file written during it counts as changed the next time.
  const sources = digestSources(projectDir, manifest.pipeline);
  const record = readJson(recordFile);
  if (record?.sources === sources && record.outputs === digestOutputs(projectDir, outDir)) return;
  try {
    await promisify(execFile)(process.execPath, ['--no-warnings', BUILD_SCRIPT, projectDir, '--dev', outDir], {
      env: { NODE_COMPILE_CACHE: path.join(os.tmpdir(), 'periberri-studio-node-cache'), ...process.env },
    });
  } catch (err) {
    throw new Error(`The assets could not be packed.\n${err.stderr || err.message}`);
  }
  writeWhole(recordFile, JSON.stringify({ sources, outputs: digestOutputs(projectDir, outDir) }));
}

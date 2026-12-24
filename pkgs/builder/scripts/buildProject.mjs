/**
 * Builds a PeriBerri project folder into `dist/*.pak` and `.periberri/*.gen.ts`.
 *
 * Usage: node pkgs/builder/scripts/buildProject.mjs <projectDir> [--dev <outDir>]
 * `--dev` writes unencrypted `.pak` files for a preview into `outDir` instead of `dist/`.
 *
 * Node loads the TypeScript sources directly, so this needs a Node version that strips types by default (22.18+).
 */

import fs from 'node:fs';
import path from 'node:path';
import { PakReader, assetKindName, deriveBuildKey } from '../../asset/src/index.ts';
import { PAK_KEY_ENV, buildProjectDir } from '../src/buildProjectDir.ts';

const [projectDir, mode, outDir] = process.argv.slice(2);
if (!projectDir) {
  console.error('Usage: node pkgs/builder/scripts/buildProject.mjs <projectDir> [--dev <outDir>]');
  process.exit(2);
}

try {
  const pakKey = process.env[PAK_KEY_ENV];
  const { ok, output, diagnostics, ranSteps, written } = buildProjectDir({
    projectDir,
    pakKey,
    ...(mode === '--dev' ? { outDir, encrypt: false, release: false } : {}),
  });
  if (ranSteps.length > 0) console.log(`[build] Ran pipeline steps: ${ranSteps.join(', ')}`);
  for (const d of diagnostics) {
    console.error(`[build] ${d.severity} ${d.code}${d.file ? ` ${d.file}` : ''}: ${d.message}`);
  }
  if (!ok) {
    console.error('[build] Failed. Nothing was written.');
    process.exit(1);
  }
  for (const file of written) {
    console.log(`[build] Wrote ${path.relative(process.cwd(), file)} (${fs.statSync(file).size} bytes)`);
  }
  if (!output) {
    console.log('[build] The packs are up to date.');
    process.exit(0);
  }
  const encrypted = (output.bootPak[6] & 1) !== 0;
  const reader = new PakReader(output.bootPak, encrypted ? { key: deriveBuildKey(pakKey) } : undefined);
  const counts = Object.entries(Object.groupBy(reader.listEntries(), (entry) => assetKindName(entry.kind)));
  console.log(`[build] boot.pak: ${counts.map(([kind, entries]) => `${entries.length} ${kind}`).join(', ') || 'empty'}`);
} catch (err) {
  console.error(`[build] ${err instanceof Error ? err.message : err}`);
  process.exit(1);
}

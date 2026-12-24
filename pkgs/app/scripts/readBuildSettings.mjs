/**
 * Tells the Studio's `build` command what `periberri.yaml` says about native builds.
 *
 * CLI: `node readBuildSettings.mjs <projectDir>` prints the `BuildSettings` as JSON, or the reason on stderr and exits
 * with 1.
 */

import fs from 'node:fs';
import path from 'node:path';
import { resolveBuildSettings } from '../../builder/src/buildSettings.ts';
import { MANIFEST_FILE, decodeProjectManifest, parseManifestYaml } from '../../builder/src/manifest.ts';

try {
  const projectDir = path.resolve(process.argv[2]);
  const manifest = decodeProjectManifest(parseManifestYaml(fs.readFileSync(path.join(projectDir, MANIFEST_FILE), 'utf8')));
  process.stdout.write(JSON.stringify(resolveBuildSettings(manifest, path.basename(projectDir))));
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
}

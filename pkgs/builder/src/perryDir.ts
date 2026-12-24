import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { MANIFEST_FILE, type ProjectManifest } from './manifest.ts';

/**
 * Absolute path of the Perry compiler in the folder that `build.perryDir` names, or `null` when builds use the one of the
 * Studio. Throws when the folder has none, so that a game is never built with another compiler than the chosen one.
 */
export function resolvePerry(projectDir: string, manifest: Pick<ProjectManifest, 'build'>): string | null {
  const { perryDir } = manifest.build;
  if (perryDir === '') return null;
  const dir = path.resolve(projectDir, perryDir.replace(/^~(?=[\\/]|$)/, () => homedir()));
  const perry = path.join(dir, process.platform === 'win32' ? 'perry.exe' : 'perry');
  if (!fs.statSync(perry, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(`build.perryDir in ${MANIFEST_FILE} names a folder without Perry: ${perry} does not exist`);
  }
  return perry;
}

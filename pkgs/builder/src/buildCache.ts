import path from 'node:path';
import { MANIFEST_FILE, type ProjectManifest } from './manifest.ts';

/**
 * Absolute path of the folder that `build.cacheDir` names. Throws when it is among the sources of the project, because
 * builds would take the cache for a part of the game.
 */
export function resolveBuildCacheDir(projectDir: string, manifest: Pick<ProjectManifest, 'build'>): string {
  const cacheDir = path.resolve(projectDir, manifest.build.cacheDir);
  const [folder] = path.relative(projectDir, cacheDir).split(path.sep);
  const isOutside = folder === '..' || path.isAbsolute(path.relative(projectDir, cacheDir));
  if (!isOutside && folder !== '.periberri') {
    throw new Error(`build.cacheDir in ${MANIFEST_FILE} must be in .periberri/ or outside the project`);
  }
  return cacheDir;
}

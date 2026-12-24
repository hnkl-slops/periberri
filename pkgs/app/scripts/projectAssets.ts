/**
 * Finds the asset files of a PeriBerri project for the Studio's dev server. The desktop backend does the same in `lib.rs`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { isAssetPath } from '../../builder/src/projectLayout.ts';

/** Lists the assets of every content group by their path from `projectDir`, without those whose name starts with a dot. */
export function listProjectAssets(projectDir: string): string[] {
  return fs
    .globSync('content/*/assets/**/*', { cwd: projectDir, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.name.startsWith('.'))
    .map((entry) => path.relative(projectDir, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'));
}

/** The file that `name` in an asset address stands for: an asset, or a pack that the preview made. Null for others. */
export function resolveProjectAsset(projectDir: string, name: string): string | null {
  if (name.split(/[\\/]/).includes('..')) return null;
  const file = isAssetPath(name)
    ? path.join(projectDir, name)
    : name.endsWith('.pak')
      ? path.join(projectDir, '.periberri/preview', name)
      : null;
  return file !== null && fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? file : null;
}

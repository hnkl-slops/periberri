/**
 * Finds the files of a project that can be the icon of its app, as `list_project_icons` of the desktop backend does.
 */

import fs from 'node:fs';
import path from 'node:path';
import { listProjectFiles } from '../../builder/src/projectScenes.ts';

/** Whether a file is in a format the build takes as an icon, going by its path. */
function isAppIconPath(file) {
  return /(^|\/)[^./][^/]*\.(png|icns)$/i.test(file);
}

/**
 * Lists the icons by their path from `projectDir`, and tells whether the build would find `current`, the icon the
 * project names now. Returns `null` when the project is not on this disk.
 */
export function listProjectIcons(projectDir, current) {
  if (!fs.existsSync(projectDir)) return null;
  const currentFile = path.resolve(projectDir, current.trim());
  return {
    files: listProjectFiles(projectDir).filter(isAppIconPath).sort(),
    current_exists: fs.statSync(currentFile, { throwIfNoEntry: false })?.isFile() ?? false,
  };
}

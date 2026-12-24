/**
 * Reads the UI theme of a PeriBerri project, which the preview, Web builds and native builds all start games with.
 */

import fs from 'node:fs';
import path from 'node:path';
import { THEME_FILE } from '../../builder/src/projectLayout.ts';
import { parseYaml } from '../../builder/src/yamlText.ts';

/**
 * Returns the contents of `THEME_FILE`, or `null` for a project without one.
 * `overlay` maps project-relative paths to unsaved contents, which win over the files on disk.
 */
export function readProjectTheme(projectDir, overlay = new Map()) {
  const file = path.join(projectDir, THEME_FILE);
  const text = overlay.get(THEME_FILE) ?? (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
  if (text === null) return null;
  try {
    return parseYaml(text) ?? {};
  } catch (err) {
    throw new Error(`${THEME_FILE} cannot be read: ${err.message}`);
  }
}

/** Source that puts `theme` in place before the game starts. Both parts are empty without a theme. */
export function themeStatements(theme) {
  if (theme === null) return { imports: '', apply: '' };
  return {
    imports: "import { setProjectTheme } from '@periberri/gui';\n",
    apply: `setProjectTheme(JSON.parse(${JSON.stringify(JSON.stringify(theme))}));`,
  };
}

/** Finds the fonts of a PeriBerri project. The preview, Web builds and native builds all start games with them. */

import fs from 'node:fs';
import path from 'node:path';
import { isFontFile, readFontInfo, type ProjectFont } from './fontFile.ts';
import { isAssetPath } from './projectLayout.ts';
import { listProjectFiles } from './projectScenes.ts';

/** The font files among the assets of the project. A file that cannot be read is left out, which builds report. */
export function readProjectFonts(projectDir: string): ProjectFont[] {
  return listProjectFiles(projectDir)
    .filter((file) => isAssetPath(file) && isFontFile(file))
    .sort()
    .flatMap((file) => {
      const info = readFontInfo(fs.readFileSync(path.join(projectDir, file)));
      return info ? [{ path: file, ...info }] : [];
    });
}

/**
 * Source that loads `fonts` from the storage of `hal` and then runs the statements `start`. A game without fonts starts
 * right away.
 */
export function startWithFontsStatements(fonts: readonly ProjectFont[], start: string): { imports: string; start: string } {
  if (fonts.length === 0) return { imports: '', start };
  const files = fonts.map(({ path: file, family, weight, style }) => ({ path: file, family, weight, style }));
  return {
    imports: "import { loadFontFiles } from '@periberri/gui';\n",
    start: `loadFontFiles(${JSON.stringify(files)}, hal.storage).then(() => {\n${start}\n});`,
  };
}

/** The fonts among the assets of the open project, which Studio draws their names with. */

import { isFontFile, readFontInfo } from '@periberri/builder';
import { listProjectAssets } from '../bridge/tauriBridge.ts';

interface LoadedFont {
  readonly family: string;
  readonly face: FontFace;
}

/** By the path of the file. Only those of `loadedRoot` are here. */
const loaded = new Map<string, LoadedFont>();
let loadedRoot = '';

/** Lists the fonts of the project at `rootPath` by path and family, and makes them usable in the pages of Studio. */
export async function loadProjectFonts(rootPath: string): Promise<ReadonlyMap<string, string>> {
  const files = (await listProjectAssets(rootPath)).filter(({ path }) => isFontFile(path));
  if (loadedRoot !== rootPath) {
    for (const { face } of loaded.values()) document.fonts.delete(face);
    loaded.clear();
    loadedRoot = rootPath;
  }
  for (const [path, { face }] of loaded) {
    if (files.some((file) => file.path === path)) continue;
    document.fonts.delete(face);
    loaded.delete(path);
  }
  await Promise.all(
    files.map(async ({ path, url }) => {
      if (loaded.has(path)) return;
      const bytes = await (await fetch(url)).arrayBuffer();
      const info = readFontInfo(new Uint8Array(bytes));
      if (!info) return;
      const face = new FontFace(info.family, bytes, { weight: info.weight, style: info.style });
      try {
        await face.load();
      } catch {
        // The browser refuses the file, as the game will. The build reports it.
        return;
      }
      // Two fields can ask at once, and the project can change meanwhile.
      if (loadedRoot !== rootPath || loaded.has(path)) return;
      document.fonts.add(face);
      loaded.set(path, { family: info.family, face });
    }),
  );
  return new Map(Array.from(loaded, ([path, { family }]) => [path, family]));
}

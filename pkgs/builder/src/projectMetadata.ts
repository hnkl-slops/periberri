/** Writes the metadata of a project for tools: what its files define, and where. */

import path from 'node:path';
import { FileCache } from './fileCache.ts';
import { isGameFile, ProjectIndex, readFileSymbols, type FileSymbols, type ProjectMetadata } from './projectIndex.ts';

/** Written into the folder of the generated files. */
export const METADATA_FILE = 'metadata.json';

const CODE_FILES = ['projectMetadata.ts', 'projectIndex.ts', 'scriptSymbols.ts', 'uiLayerFile.ts', 'yamlText.ts', '../../dialogue/src/parser.ts', '../../dialogue/src/argumentList.ts'].map((file) =>
  path.join(import.meta.dirname, file),
);

/** Whether `readProjectMetadata` needs the text of the file. */
export function isMetadataSource(file: string): boolean {
  return isGameFile(file) && /\.(?:tsx?|pbtalk|scene\.yaml|prefab\.yaml)$/.test(file);
}

/** Reads what `files` define. With a `cacheDir`, those that did not change since the last run are taken from it. */
export function readProjectMetadata(files: readonly { path: string; content: string }[], cacheDir: string | null): ProjectMetadata {
  if (cacheDir === null) {
    const index = new ProjectIndex();
    index.update(Object.fromEntries(files.map((file) => [file.path, file])));
    return index.metadata;
  }
  // A file that is not complete gives no symbols, which JSON has no value for on its own.
  const cache = new FileCache<{ symbols?: FileSymbols | null }>(path.join(cacheDir, 'files/symbols.json'), [import.meta.filename, ...CODE_FILES]);
  const index = new ProjectIndex((file, content) => cache.get(file, content, () => ({ symbols: readFileSymbols(file, content) })).symbols);
  index.update(Object.fromEntries(files.map((file) => [file.path, file])));
  cache.save();
  return index.metadata;
}

export function formatMetadata({ vocabulary, uiLayers, procedures, textTags, components, uiComponents, scenes, openedScenes, dialogueScenes }: ProjectMetadata): string {
  return `${JSON.stringify({ ...vocabulary, uiLayers: Array.from(uiLayers, ([name, { path }]) => ({ name, file: path })), procedures, textTags, components, uiComponents, scenes, openedScenes, dialogueScenes }, null, 2)}\n`;
}

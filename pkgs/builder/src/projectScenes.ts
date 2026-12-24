/**
 * Reads the scene and prefab files of a PeriBerri project into the `SceneBundle` that `GameApp.loadScenes` takes, and
 * finds the UI layers that they list. The preview, Web builds and native builds all start games with it, and so do the tests
 * of a game through `@periberri/testing`.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { PrefabDef, SceneBundle, SceneDefinition } from '@periberri/core';
import { FileCache } from './fileCache.ts';
import { isSandboxPath, PREFAB_FILE_SUFFIX } from './projectLayout.ts';
import { parseSceneYaml, SCENE_FILE_SUFFIX } from './sceneYaml.ts';
import type { UiComponent } from './projectIndex.ts';
import { isMetadataSource, readProjectMetadata } from './projectMetadata.ts';
import { listSceneUiLayers, selectUiComponents } from './sceneUiLayers.ts';
import { parseYaml } from './yamlText.ts';

const SKIPPED_DIRS = new Set(['node_modules', '.periberri', '.periberri-studio', 'dist', 'target', '.git']);

/** The modules that parse the files. */
const CODE_FILES = [import.meta.filename, path.join(import.meta.dirname, 'sceneYaml.ts'), path.join(import.meta.dirname, 'yamlText.ts')];

/** Lists the files of a project by their path from `root`, except in the folders that tools fill. */
export function listProjectFiles(root: string, dir = ''): string[] {
  if (!fs.existsSync(path.join(root, dir))) return [];
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const rel = dir ? `${dir}/${entry.name}` : entry.name;
    if (entry.isDirectory()) return SKIPPED_DIRS.has(entry.name) ? [] : listProjectFiles(root, rel);
    return entry.isFile() ? [rel] : [];
  });
}

/**
 * Returns the bundle, or `null` for a project whose `entryScene` is not a `.scene.yaml` file.
 * `overlay` maps project-relative paths to unsaved contents, which win over the files on disk. With a `cacheDir`, files
 * that did not change since the last run are not parsed again.
 */
export function readProjectScenes(
  projectDir: string,
  entryScene: unknown,
  overlay: ReadonlyMap<string, string> = new Map(),
  cacheDir: string | null = null,
): SceneBundle | null {
  if (typeof entryScene !== 'string' || !entryScene.endsWith(SCENE_FILE_SUFFIX)) return null;

  const paths = [...new Set([...listProjectFiles(projectDir), ...overlay.keys()])].filter((rel) => !isSandboxPath(rel)).sort();
  if (!paths.includes(entryScene)) throw new Error(`entryScene ${entryScene} does not exist`);

  const cache = cacheDir === null ? null : new FileCache<unknown>(path.join(cacheDir, 'files/scenes.json'), CODE_FILES);
  const readFile = (rel: string, parse: (text: string) => unknown): Record<string, unknown> | null => {
    const text = overlay.get(rel) ?? fs.readFileSync(path.join(projectDir, rel), 'utf8');
    try {
      return (cache ? cache.get(rel, text, () => parse(text)) : parse(text)) as Record<string, unknown> | null;
    } catch (err) {
      throw new Error(`${rel} cannot be read: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  /** Reads every file with `suffix`, checking that each has its own value under `key`. */
  const readAll = <File>(suffix: string, key: string, parse: (text: string) => unknown): File[] => {
    const pathByName = new Map<string, string>();
    return paths
      .filter((rel) => rel.endsWith(suffix))
      .map((rel) => {
        const content = readFile(rel, parse);
        const name = content?.[key];
        if (typeof name !== 'string' || !name) throw new Error(`${rel} has no "${key}"`);
        if (pathByName.has(name)) throw new Error(`${rel} and ${pathByName.get(name)} both have the ${key} "${name}"`);
        pathByName.set(name, rel);
        return content as File;
      });
  };

  const scenes = readAll<SceneDefinition>(SCENE_FILE_SUFFIX, 'id', parseSceneYaml);
  const scenePaths = paths.filter((rel) => rel.endsWith(SCENE_FILE_SUFFIX));
  const prefabs = readAll<PrefabDef>(PREFAB_FILE_SUFFIX, 'name', parseYaml);
  cache?.save();
  return {
    entry: scenes[scenePaths.indexOf(entryScene)]!.id,
    scenes,
    prefabs,
  };
}

/** Finds the components in JSX that the scenes list, for `uiComponentStatements`. `overlay` and `cacheDir` are as in `readProjectScenes`. */
export function findUsedUiComponents(
  projectDir: string,
  scenes: SceneBundle | null,
  overlay: ReadonlyMap<string, string> = new Map(),
  cacheDir: string | null = null,
): UiComponent[] {
  const names = listSceneUiLayers(scenes?.scenes ?? []);
  if (names.size === 0) return [];
  const paths = new Set([...listProjectFiles(projectDir), ...overlay.keys()]);
  const files = [...paths]
    .filter((rel) => /\.tsx?$/.test(rel) && isMetadataSource(rel))
    .map((rel) => ({ path: rel, content: overlay.get(rel) ?? fs.readFileSync(path.join(projectDir, rel), 'utf8') }));
  return selectUiComponents(names, readProjectMetadata(files, cacheDir).uiComponents);
}

/** Source that gives the GUI the `components`, each imported from `pathOf` its file. Both parts are empty without any. */
export function uiComponentStatements(components: readonly UiComponent[], pathOf: (file: string) => string): { imports: string; apply: string } {
  if (components.length === 0) return { imports: '', apply: '' };
  const imports = components.map(({ name, path: file }, index) => `import { ${name} as uiComponent${index} } from ${JSON.stringify(pathOf(file))};\n`);
  return {
    imports: `import { setUiComponents } from '@periberri/gui';\n${imports.join('')}`,
    apply: `setUiComponents({ ${components.map(({ name }, index) => `${JSON.stringify(name)}: uiComponent${index}`).join(', ')} });`,
  };
}

/** Source of a statement that hands `bundle` to the game in variable `game`. Empty without a bundle. */
export function loadScenesStatement(bundle: SceneBundle | null): string {
  if (!bundle) return '';
  return `game.loadScenes(JSON.parse(${JSON.stringify(JSON.stringify(bundle))}));`;
}

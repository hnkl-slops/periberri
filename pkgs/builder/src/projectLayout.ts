/**
 * The standard folders of a game project, and the checks that a project follows them. Every tool that looks for a file
 * or makes one takes its place from here. Paths are from the root of the project, with `/` between the parts.
 */

import type { BuildDiagnostic } from './builder.ts';
import type { ProjectManifest } from './manifest.ts';
import { SCENE_FILE_SUFFIX } from './sceneYaml.ts';

const CONTENT_DIR = 'content';
/** The group that every other group may use. A game that is not split has only this one. */
const MAIN_GROUP = 'main';
const MAIN_DIR = `${CONTENT_DIR}/${MAIN_GROUP}`;
const SOURCE_DIR = 'src';
const TOOLS_DIR = 'tools';
const SANDBOX_DIR = 'sandbox';

export const PREFAB_FILE_SUFFIX = '.prefab.yaml';
export const SKETCH_FILE_SUFFIX = '.sketch.yaml';
/** A UI layer that Studio edits. Other components in TSX belong in `src/`. */
export const UI_LAYER_FILE_SUFFIX = '.ui.tsx';

/** Where Studio puts a new UI layer. */
export const UI_FOLDER = `${MAIN_DIR}/ui`;
export const THEME_FILE = `${UI_FOLDER}/theme.yaml`;
/** Where Studio puts a picture that is chosen from outside the project. */
export const IMAGE_FOLDER = `${MAIN_DIR}/assets/images`;
/** Where Studio puts a font that is chosen from outside the project. */
export const FONT_FOLDER = `${MAIN_DIR}/assets/fonts`;
/** Where a new project, and a scene or a sketch made without a path, is put. */
export const DEFAULT_ENTRY_SCRIPT = `${SOURCE_DIR}/main.ts`;
export const DEFAULT_ENTRY_SCENE = `${MAIN_DIR}/scenes/main${SCENE_FILE_SUFFIX}`;
export const DEFAULT_SKETCH_FILE = `${MAIN_DIR}/levels/main${SKETCH_FILE_SUFFIX}`;
export const DEFAULT_SCENARIO_FILE = `${MAIN_DIR}/scenarios/main.pbtalk`;

const ASSET_KIND_DIRS = ['images', 'models', 'audio', 'fonts'];
const VAGUE_DIRS = new Set(['misc', 'util', 'utils']);

/** The folder of a content group that each kind of file belongs in. */
const FOLDER_BY_SUFFIX: readonly (readonly [suffix: string, folder: string])[] = [
  [SCENE_FILE_SUFFIX, 'scenes'],
  [PREFAB_FILE_SUFFIX, 'prefabs'],
  [SKETCH_FILE_SUFFIX, 'levels'],
  [UI_LAYER_FILE_SUFFIX, 'ui'],
  ['.pbtalk', 'scenarios'],
  ['.ftl', 'locales'],
];

/** Formats that Studio and the builds do not read, with the one to use. */
const REPLACED_SUFFIXES: readonly (readonly [suffix: string, replacement: string])[] = [
  ['.scene.ts', SCENE_FILE_SUFFIX],
  ['.scene.json', SCENE_FILE_SUFFIX],
  ['.prefab.json', PREFAB_FILE_SUFFIX],
  ['.sketch.json', SKETCH_FILE_SUFFIX],
  ['.ui.yaml', UI_LAYER_FILE_SUFFIX],
];

/** A text file of the project. `content` is read only for the files that `isCheckedText` accepts. */
export interface LayoutFile {
  readonly path: string;
  readonly content?: string;
}

/** Whether `path` is an experiment, which stays out of previews and builds. */
export function isSandboxPath(path: string): boolean {
  return path.startsWith(`${SANDBOX_DIR}/`);
}

/** Splits a path under `content/` into its group, the folder in the group, and the rest. */
function splitContentPath(path: string): { group: string; folder: string; rest: string } | null {
  const [top, group, folder, ...rest] = path.split('/');
  return top === CONTENT_DIR && group && folder && rest.length > 0 ? { group, folder, rest: rest.join('/') } : null;
}

/** Whether `path` is packed as an asset. */
export function isAssetPath(path: string): boolean {
  return splitContentPath(path)?.folder === 'assets';
}

/** The language of a translation file, or null for other files. */
export function localeOfPath(path: string): string | null {
  const place = splitContentPath(path);
  if (place?.folder !== 'locales' || !path.endsWith('.ftl')) return null;
  return place.rest.split('/')[0]!.replace(/\.ftl$/, '');
}

/** The translation files of `locale` among `paths`, sorted. */
export function localeFilesOf(paths: Iterable<string>, locale: string): string[] {
  return [...paths].filter((path) => localeOfPath(path) === locale).sort();
}

/** The file that takes the translations no other file has. */
export function defaultLocaleFile(paths: Iterable<string>, locale: string): string {
  const folder = `${MAIN_DIR}/locales/${locale}`;
  return [...paths].some((path) => path.startsWith(`${folder}/`)) ? `${folder}/dialogue.ftl` : `${folder}.ftl`;
}

const CODE_FILE = /\.tsx?$/;
const TEST_FILE = /\.test\.tsx?$/;

/** Whether `checkProjectLayout` looks inside the file. */
export function isCheckedText(path: string): boolean {
  if (path.startsWith(`${SOURCE_DIR}/`)) return CODE_FILE.test(path) && !TEST_FILE.test(path);
  if (path.endsWith(UI_LAYER_FILE_SUFFIX)) return true;
  return path.startsWith(`${CONTENT_DIR}/`) && !isAssetPath(path) && /\.(?:ya?ml|json|pbtalk)$/.test(path);
}

/** Paths under `content/` that `text` spells out in full. Those that code puts together are not among them. */
function contentPathsIn(text: string): Set<string> {
  return new Set(Array.from(text.matchAll(/(?<![\w./-])content\/[^\s'"`,\]})$]+\.[A-Za-z0-9]+(?![\w$/])/g), ([path]) => path));
}

/** The files that the code at `from` imports by a relative path. */
function relativeImportsOf(from: string, code: string): string[] {
  const folder = from.split('/').slice(0, -1);
  return Array.from(code.matchAll(/(?:\bfrom|\bimport)\s*\(?\s*(['"])(\.[^'"]+)\1/g), ([, , specifier]) => {
    const parts = [...folder];
    for (const part of specifier!.split('?')[0]!.split('/')) {
      if (part === '..') parts.pop();
      else if (part !== '.') parts.push(part);
    }
    return parts.join('/');
  });
}

function checkPlace(path: string): string | null {
  const parts = path.split('/');
  if (parts.slice(0, -1).some((part) => VAGUE_DIRS.has(part.toLowerCase()))) {
    return 'A folder is named after what is in it, not "misc" or "utils".';
  }
  if (path === `${SOURCE_DIR}/index.ts`) return 'A game is not a library. Import the files of src/ directly.';
  if (CODE_FILE.test(path) && !path.endsWith(UI_LAYER_FILE_SUFFIX) && parts[0] === CONTENT_DIR) return `Code belongs in ${SOURCE_DIR}/.`;
  const place = splitContentPath(path);
  if (place?.folder === 'assets') {
    const kind = place.rest.split('/')[0]!;
    const fits = place.rest.includes('/') && ASSET_KIND_DIRS.includes(kind);
    return fits ? null : `Assets belong in ${ASSET_KIND_DIRS.map((dir) => `assets/${dir}/`).join(', ')}.`;
  }
  const expected = FOLDER_BY_SUFFIX.find(([suffix]) => path.endsWith(suffix))?.[1];
  return expected && place?.folder !== expected ? `This belongs in ${CONTENT_DIR}/<group>/${expected}/.` : null;
}

/** Why the build would leave `path` out of the game without a word, or null. */
function checkUnread(path: string): string | null {
  const replaced = REPLACED_SUFFIXES.find(([suffix]) => path.endsWith(suffix));
  if (replaced) return `This format is not read. Write it as ${replaced[1]}.`;
  if (path.startsWith('assets/')) return `Assets are read from ${CONTENT_DIR}/<group>/assets/.`;
  if (path.startsWith('locales/')) return `Translations are read from ${CONTENT_DIR}/<group>/locales/.`;
  if (path.startsWith('ui/theme.') || (path.endsWith('/ui/theme.yaml') && path !== THEME_FILE)) {
    return `The theme is read from ${THEME_FILE}.`;
  }
  return null;
}

function checkImport(from: string, to: string): Pick<BuildDiagnostic, 'severity' | 'message'> | null {
  if (isSandboxPath(to)) return { severity: 'error', message: `The game may not import ${to}, which is an experiment.` };
  if (to.startsWith(`${TOOLS_DIR}/`)) return { severity: 'warning', message: `The game may not import ${to}, which runs at build time.` };
  const topic = /^src\/(.+?\/)?view\//.exec(to)?.[1];
  if (topic && from.startsWith(`${SOURCE_DIR}/${topic}`) && !from.includes('/view/')) {
    return { severity: 'warning', message: `The rules may not import what draws them, ${to}.` };
  }
  return null;
}

function checkContentPath(from: string, to: string, existing: ReadonlySet<string>): string | null {
  if (!existing.has(to)) return `${to} does not exist.`;
  const own = splitContentPath(from)?.group;
  const other = splitContentPath(to)?.group;
  if (own === undefined || other === own || other === MAIN_GROUP) return null;
  return `The group "${own}" may use only its own files and those of "${MAIN_GROUP}", not ${to}.`;
}

/**
 * Reports where a project departs from the standard folders. What would be missing from the game, or would come and go
 * with an experiment, is an error. The rest is a warning. `assetPaths` are files known to exist besides `files`. Leave it
 * out when they are not known, and the paths of assets are not checked.
 */
export function checkProjectLayout(
  files: readonly LayoutFile[],
  manifest: Pick<ProjectManifest, 'entryScene' | 'entryScript' | 'locales'>,
  assetPaths?: readonly string[],
): BuildDiagnostic[] {
  const found: BuildDiagnostic[] = [];
  const report = (severity: BuildDiagnostic['severity'], code: string, file: string, message: string) =>
    found.push({ severity, code, file, message });
  const checked = files.filter(({ path }) => !isSandboxPath(path));
  const paths = [...checked.map(({ path }) => path), ...(assetPaths ?? [])];
  const existing = new Set(paths);

  if (!manifest.entryScene) report('warning', 'missing-entry-scene', 'periberri.yaml', 'entryScene names no scene.');
  if (!manifest.entryScript) report('warning', 'missing-entry-script', 'periberri.yaml', 'entryScript names no script.');

  for (const path of existing) {
    const unread = checkUnread(path);
    const misplaced = unread === null ? checkPlace(path) : null;
    if (unread !== null) report('error', 'unread-file', path, unread);
    if (misplaced !== null) report('warning', 'misplaced-file', path, misplaced);
  }

  for (const locale of manifest.locales) {
    for (const path of localeFilesOf(existing, locale)) {
      const folder = path.replace(/\.ftl$/, '/');
      if (splitContentPath(path)!.rest.includes('/') || !paths.some((other) => other.startsWith(folder))) continue;
      report('error', 'two-locale-places', path, `Keep either this file or the folder ${folder}, not both.`);
    }
  }

  for (const { path, content } of checked) {
    if (content === undefined || !isCheckedText(path)) continue;
    for (const target of contentPathsIn(content)) {
      if (assetPaths === undefined && isAssetPath(target)) continue;
      const problem = checkContentPath(path, target, existing);
      if (problem !== null) report('error', 'bad-reference', path, problem);
    }
    if (!CODE_FILE.test(path)) continue;
    for (const target of relativeImportsOf(path, content)) {
      const problem = checkImport(path, target);
      if (problem !== null) report(problem.severity, 'bad-import', path, problem.message);
    }
  }
  return found;
}

/** Reports pipeline steps that write outside the assets of a group. */
export function checkPipelineOutputs(steps: readonly { readonly name: string; readonly outputs: readonly string[] }[]): BuildDiagnostic[] {
  return steps.flatMap(({ name, outputs }) =>
    outputs
      .filter((output) => !isAssetPath(`${output}/`))
      .map((output) => ({
        severity: 'warning' as const,
        code: 'misplaced-output',
        file: 'periberri.yaml',
        message: `pipeline.${name} writes ${output}. Outputs belong in ${CONTENT_DIR}/<group>/assets/.`,
      })),
  );
}

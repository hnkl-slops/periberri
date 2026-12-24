import type { ProjectEntry } from './studioProject.ts';

const REPO_ROOT = '../../../../';

/**
 * Lazy loaders for the text files of every folder under `examples/`.
 * The extensions and skipped folders match `read_project_dir` in the desktop backend.
 */
const SOURCE_LOADERS = import.meta.glob<string>(
  [
    '../../../../examples/*/**/*.{json,yaml,pbtalk,ts,tsx,ftl}',
    '!**/node_modules/**',
    '!**/dist/**',
    '!**/target/**',
  ],
  { query: '?raw', import: 'default' },
);

// The website's dev server sends a hot update when an example changes. Accepting it here keeps the store,
// and the open project in it, alive. `hot.data` hands this instance the new loaders.
if (import.meta.hot) {
  import.meta.hot.data.loaders = SOURCE_LOADERS;
  import.meta.hot.accept();
}

function currentLoaders(): typeof SOURCE_LOADERS {
  return import.meta.hot?.data.loaders ?? SOURCE_LOADERS;
}

/** Folder names under `examples/` that contain a `periberri.yaml`. */
export const EXAMPLE_FOLDERS: readonly string[] = Object.keys(SOURCE_LOADERS)
  .map((key) => /\/examples\/([^/]+)\/periberri\.yaml$/.exec(key)?.[1])
  .filter((name) => name !== undefined)
  .sort();

/** Reads an example's files without the desktop backend. `null` when `rootPath` isn't an example. */
export async function readBundledExample(rootPath: string): Promise<ProjectEntry[] | null> {
  const folder = /^examples\/([^/]+)\/?$/.exec(rootPath)?.[1];
  if (!folder || !EXAMPLE_FOLDERS.includes(folder)) return null;

  const prefix = `${REPO_ROOT}examples/${folder}/`;
  return Promise.all(
    Object.entries(currentLoaders())
      .filter(([key]) => key.startsWith(prefix))
      .map(async ([key, load]) => ({ path: key.slice(prefix.length), content: await load() })),
  );
}

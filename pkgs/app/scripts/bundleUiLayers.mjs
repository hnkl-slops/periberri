/**
 * Makes edited `.ui.tsx` files into modules that a running preview puts in place of the ones it has. They take what they
 * import from the scripts that the page has already, so nothing else is bundled again and the game goes on.
 *
 * CLI: reads the input of `bundleUiLayers` as JSON from stdin and writes `{ layers }` or `{ error }` to stdout.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { listModuleImports } from '../../builder/src/moduleImports.ts';
import { readUiLayer } from '../../builder/src/uiLayerFile.ts';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = path.resolve(appDir, '../..');
const ENGINE_SPECIFIER = /^@periberri\//;

let transform;

/** Oxc as Vite has it. Loading all of Vite would take longer than an edit may. */
async function importTransform() {
  const vite = createRequire(path.join(appDir, 'package.json')).resolve('vite');
  transform ??= (await import(pathToFileURL(createRequire(vite).resolve('rolldown/utils')).href)).transformSync;
  return transform;
}

/** What a module of the game is called in `__PERIBERRI_PARTS__.modules`: its path in the project, or its name for one from npm. */
const moduleIdOf = (file, specifier) => (specifier.startsWith('.') ? path.posix.join(path.posix.dirname(file), specifier) : specifier);

/** The modules of the game that the layer at `file` imports. */
export function listGameImports(file, source) {
  return listModuleImports(source)
    .filter(({ from, isType }) => !isType && !ENGINE_SPECIFIER.test(from))
    .map(({ from }) => moduleIdOf(file, from));
}

/** Source of a statement that takes what an import names from the scripts of the page. */
function writeImport(file, { from, namespace, names }) {
  const id = JSON.stringify(moduleIdOf(file, from));
  const module = ENGINE_SPECIFIER.test(from) ? `(await globalThis.__PERIBERRI_PARTS__.engine.promise)[${id}]` : `globalThis.__PERIBERRI_PARTS__.modules[${id}]`;
  const taken = names.map(({ imported, local }) => `${JSON.stringify(imported)}: ${local}`);
  return [...(namespace === undefined ? [] : [`const ${namespace} = ${module};`]), ...(taken.length > 0 ? [`const { ${taken.join(', ')} } = ${module};`] : [])].join(' ');
}

/** The files that are changed or import one that is, each after those that it imports. */
function orderChanged(files, changed) {
  const imports = new Map(files.map(({ path: file, source }) => [file, listGameImports(file, source)]));
  const isStale = (file, above = []) =>
    changed.includes(file) || (!above.includes(file) && (imports.get(file) ?? []).some((from) => imports.has(from) && isStale(from, [...above, file])));
  const ordered = new Set();
  const visit = (file, above = []) => {
    if (above.includes(file)) return;
    for (const from of imports.get(file)) if (imports.has(from)) visit(from, [...above, file]);
    if (isStale(file)) ordered.add(file);
  };
  for (const file of imports.keys()) visit(file);
  return [...ordered];
}

/**
 * `files` are all `.ui.tsx` files of the project, and `changed` the paths of those that were edited. Returns the modules
 * in the order in which the page has to take them. Throws for a text that does not parse.
 */
export async function bundleUiLayers({ projectDir, files, changed }) {
  const transformSync = await importTransform();
  const root = path.resolve(repoRoot, projectDir);
  const sources = new Map(files.map(({ path: file, source }) => [file, source]));
  return orderChanged(files, changed).map((file) => {
    const source = sources.get(file);
    const { code, errors } = transformSync(path.join(root, file).split(path.sep).join('/'), source, {
      lang: 'tsx',
      // As in the bundle of the preview, with the place of each element.
      jsx: { runtime: 'automatic', importSource: '@periberri/gui', development: true },
    });
    if (errors.length > 0) throw new Error(`${file}: ${errors[0].message}`);
    const linked = listModuleImports(code).reduceRight(
      (text, statement) => text.slice(0, statement.start) + writeImport(file, statement) + text.slice(statement.end),
      code,
    );
    return { path: file, name: readUiLayer(source)?.id ?? null, code: linked };
  });
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.stdout.write(JSON.stringify({ layers: await bundleUiLayers(JSON.parse(fs.readFileSync(0, 'utf8'))) }));
  } catch (err) {
    process.stdout.write(JSON.stringify({ error: err instanceof Error ? err.message : String(err) }));
  }
}

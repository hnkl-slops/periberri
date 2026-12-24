/**
 * Refuses a game that uses a global which is not there on every platform, such as `document`, `localStorage` or `process`.
 * A native build has no browser and a browser has no Node, so a game reaches the platform through `app.hal`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { FileCache } from '../../builder/src/fileCache.ts';

/** What every platform has besides the language itself. Each was tried in a program compiled by Perry. */
const SHARED_GLOBALS = [
  'AbortController',
  'TextDecoder',
  'TextEncoder',
  'URL',
  'URLSearchParams',
  'atob',
  'btoa',
  'clearInterval',
  'clearTimeout',
  'console',
  'crypto',
  'performance',
  'queueMicrotask',
  'setInterval',
  'setTimeout',
  'structuredClone',
];
const LANGUAGE_GLOBALS = vm.runInNewContext('Object.getOwnPropertyNames(globalThis)').filter((name) => name !== 'console');
const ALLOWED = new Set([...LANGUAGE_GLOBALS, ...SHARED_GLOBALS, 'arguments', 'undefined']);
/** A file started with `?worker&inline` also has these, which `stageNativeProject.mjs` supplies in native builds. */
const WORKER_GLOBALS = new Set(['onmessage', 'postMessage']);

const INSTEAD = {
  AudioContext: 'AudioMixer of @periberri/audio with app.hal.audio',
  Worker: "import MyWorker from './my.worker.ts?worker&inline'",
  devicePixelRatio: 'app.hal.window.dpr',
  document: 'app.hal, and GpuCanvas of @periberri/gui to draw',
  fetch: 'app.hal.net.fetch',
  history: 'app.hal.page',
  indexedDB: 'app.hal.storage',
  localStorage: 'app.hal.storage',
  location: 'app.hal.page',
  navigator: 'app.hal',
  requestAnimationFrame: 'onRender of defineGame',
  window: 'app.hal.window and app.hal.input',
};

/** Nodes of TypeScript that hold code. All the others are types, which are gone when the game runs. */
const TYPED_CODE = new Set([
  'TSAsExpression',
  'TSEnumBody',
  'TSEnumDeclaration',
  'TSEnumMember',
  'TSExportAssignment',
  'TSInstantiationExpression',
  'TSNonNullExpression',
  'TSParameterProperty',
  'TSSatisfiesExpression',
  'TSTypeAssertion',
]);

function unwrap(node) {
  while (node && (node.type === 'ParenthesizedExpression' || (TYPED_CODE.has(node.type) && node.expression))) node = node.expression;
  return node;
}

/** Calls `visit` with the names a pattern declares. */
export function eachDeclaredName(pattern, visit) {
  if (!pattern) return;
  if (pattern.type === 'Identifier') visit(pattern.name);
  else if (pattern.type === 'ObjectPattern') pattern.properties.forEach((p) => eachDeclaredName(p.type === 'RestElement' ? p.argument : p.value, visit));
  else if (pattern.type === 'ArrayPattern') pattern.elements.forEach((element) => eachDeclaredName(element, visit));
  else if (pattern.type === 'AssignmentPattern') eachDeclaredName(pattern.left, visit);
  else if (pattern.type === 'RestElement') eachDeclaredName(pattern.argument, visit);
  else if (pattern.type === 'TSParameterProperty') eachDeclaredName(pattern.parameter, visit);
}

const isFunction = ({ type }) => type === 'FunctionDeclaration' || type === 'FunctionExpression' || type === 'ArrowFunctionExpression';

/**
 * The names declared right in the scope that `node` opens, or null for a node that opens none. A `var` counts for the
 * block it is written in.
 */
function declaredIn(node) {
  const names = new Set();
  const add = (name) => names.add(name);
  const addStatement = (statement) => {
    const declaration = statement?.declaration ?? statement;
    if (declaration?.type === 'VariableDeclaration') declaration.declarations.forEach(({ id }) => eachDeclaredName(id, add));
    else if (declaration?.type === 'ImportDeclaration') declaration.specifiers.forEach(({ local }) => add(local.name));
    else if (declaration?.id?.type === 'Identifier') add(declaration.id.name);
  };
  if (isFunction(node)) {
    // The parser gives the parameters as a list, or as a node with the list in it.
    (node.params.items ?? node.params).forEach((param) => eachDeclaredName(param, add));
    if (node.id) add(node.id.name);
  } else if (node.type === 'Program' || node.type === 'BlockStatement' || node.type === 'StaticBlock') node.body.forEach(addStatement);
  else if (node.type === 'SwitchStatement') node.cases.forEach(({ consequent }) => consequent.forEach(addStatement));
  else if (node.type === 'ForStatement') addStatement(node.init);
  else if (node.type === 'ForOfStatement' || node.type === 'ForInStatement') addStatement(node.left);
  else if (node.type === 'CatchClause') eachDeclaredName(node.param, add);
  else if (node.type === 'ClassExpression' && node.id) add(node.id.name);
  else return null;
  return names;
}

/** Every use of a global in `program` that `allowed` does not have, as `{ name, start }`. */
function findForeignGlobals(program, isAllowed) {
  const found = [];
  const visit = (node, scopes) => {
    if (Array.isArray(node)) {
      node.forEach((child) => visit(child, scopes));
      return;
    }
    if (typeof node?.type !== 'string') return;
    if (node.type.startsWith('TS') && !TYPED_CODE.has(node.type)) return;
    if (node.type.startsWith('Import') && node.type !== 'ImportExpression') return;
    if (node.type.startsWith('Export') && (node.source || node.exportKind === 'type')) return;
    if (node.type === 'ExportSpecifier') {
      if (node.exportKind !== 'type') visit(node.local, scopes);
      return;
    }
    const isDeclared = (name) => scopes.some((names) => names.has(name));
    if (node.type === 'Identifier') {
      if (!isDeclared(node.name) && !isAllowed(node.name)) found.push({ name: node.name, start: node.start });
      return;
    }
    if (node.type === 'MemberExpression' || node.type === 'VariableDeclarator') {
      // `globalThis.document`, and `const { document } = globalThis`
      const object = unwrap(node.type === 'MemberExpression' ? node.object : node.init);
      if (object?.type === 'Identifier' && object.name === 'globalThis') {
        const keys =
          node.type === 'MemberExpression'
            ? [node.property]
            : node.id.type === 'ObjectPattern'
              ? node.id.properties.map(({ key }) => key)
              : [];
        for (const key of keys) {
          const name = key?.name ?? key?.value;
          if (!isAllowed(name)) found.push({ name: String(name), start: key?.start ?? node.start });
        }
      }
    }
    const declared = declaredIn(node);
    const inner = declared ? [declared, ...scopes] : scopes;
    for (const [key, child] of Object.entries(node)) {
      const isName = (key === 'key' || key === 'property') && !node.computed;
      const isLabel = key === 'label' || node.type === 'MetaProperty';
      const isJsxName = node.type.startsWith('JSX') && (key === 'name' || key === 'object');
      if (!isName && !isLabel && !isJsxName) visit(child, inner);
    }
  };
  visit(program, []);
  return found;
}

/**
 * The names that `source` uses and not every platform has, with their lines, and the relative paths it imports. Null for a
 * file that does not parse, since the build that follows reports that better.
 */
function readUses(file, source, parseSync) {
  const { program, errors } = parseSync(file, source);
  if (errors.length > 0) return null;
  const uses = findForeignGlobals(program, (name) => ALLOWED.has(name)).map(({ name, start }) => ({
    name,
    line: source.slice(0, start).split('\n').length,
  }));
  return { uses, imports: importedPaths(program) };
}

/**
 * Throws with the places where the game that starts at `entry` uses such a global. It follows the relative imports, so
 * tests and tools are left alone. `readFile` returns the text of a path, or undefined for a file that does not exist.
 * With a `cacheDir`, files that did not change since the last run are not parsed again.
 */
export function checkGameGlobals(entry, projectDir, parseSync, readFile = readFromDisk, cacheDir = null) {
  const cache = cacheDir === null ? null : new FileCache(path.join(cacheDir, 'files/globals.json'), [fileURLToPath(import.meta.url)]);
  const problems = [];
  const seen = new Set();
  const pending = [{ file: entry, isWorker: false }];
  for (let next = pending.pop(); next; next = pending.pop()) {
    const { file, isWorker } = next;
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFile(file);
    if (source === undefined || !/\.[cm]?[jt]sx?$/.test(file)) continue;
    const read = () => readUses(file, source, parseSync);
    const place = path.relative(projectDir, file).replaceAll('\\', '/');
    const found = cache ? cache.get(place, source, read) : read();
    if (!found) continue;
    for (const { name, line } of found.uses) {
      if (isWorker && WORKER_GLOBALS.has(name)) continue;
      problems.push(`${place}:${line} uses ${name}${INSTEAD[name] ? `. Use ${INSTEAD[name]}` : ''}`);
    }
    for (const specifier of found.imports) {
      const [target, query] = specifier.split('?');
      const resolved = resolveFile(path.resolve(path.dirname(file), target), readFile);
      if (resolved && query !== 'raw') pending.push({ file: resolved, isWorker: query?.startsWith('worker') === true });
    }
  }
  cache?.save();
  if (problems.length === 0) return;
  throw new Error(`A game may only use what every platform has.\n${problems.sort().join('\n')}`);
}

/** The relative paths a file imports or exports from, without those that only bring types. */
function importedPaths(program) {
  const paths = [];
  const add = (source) => {
    if (typeof source?.value === 'string' && source.value.startsWith('.')) paths.push(source.value);
  };
  const visit = (node) => {
    if (Array.isArray(node)) node.forEach(visit);
    if (typeof node?.type !== 'string') return;
    if (node.type === 'ImportDeclaration' || node.type.startsWith('Export')) {
      if (node.importKind !== 'type' && node.exportKind !== 'type') add(node.source);
    }
    if (node.type === 'ImportExpression') add(node.source);
    Object.values(node).forEach(visit);
  };
  visit(program.body);
  return paths;
}

function resolveFile(target, readFile) {
  return ['', '.ts', '.tsx', '.js', '/index.ts', '/index.tsx'].map((end) => target + end).find((file) => readFile(file) !== undefined);
}

function readFromDisk(file) {
  return fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(file, 'utf8') : undefined;
}

/**
 * Prepares a PeriBerri project for `perry compile` (native build and Run Native).
 *
 * Writes `<project>/.periberri/native-build/` containing:
 * - `project/`: a copy of the project sources
 * - `node_modules/@periberri/*`: copies of the engine packages, and `native/periberri-wgpu`, `native/periberri-gui`
 *   and `native/periberri-fetch`, as links while Perry still has to compile them
 * - `main.ts`: opens the native window, hands the project's scene and prefab files to the game that
 *   `entryScript` exports by default, and calls `run(hal)` on it
 * - `devtools/`: a copy of `nativeDevtools/`, only for a run on this machine
 * - `titlebar/`: a copy of `nativeTitleBar/`, only for desktops
 * - `package.json`: the Perry settings that allow compiling `@periberri/*` and linking periberri-wgpu, and that keep the
 *   compiled objects in `build.cacheDir` of `periberri.yaml`
 *
 * Every `.tsx` file is rewritten into plain `jsx()` calls first. Perry routes JSX syntax to its
 * own HTML runtime and ignores `jsxImportSource`, so untransformed `@periberri/gui` elements
 * would come out as empty objects.
 *
 * The last argument says where the game reads its `.pak` files: packed now for a run on this machine, from inside the
 * executable, or from the folder of the app.
 *
 * CLI: `node stageNativeProject.mjs <projectDir> <target> <preview|embedded|beside>` prints `{ entry, stageDir, title, perry }` as
 * JSON, or the reason on stderr and exits with 1. `perry` is the compiler that `build.perryDir` of `periberri.yaml` names, or `null`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveBuildCacheDir } from '../../builder/src/buildCache.ts';
import { parseAspectRatio } from '../../builder/src/displaySettings.ts';
import { MANIFEST_FILE, decodeProjectManifest, parseManifestYaml, setLocalesStatement } from '../../builder/src/manifest.ts';
import { checkGameGlobals } from './checkGameGlobals.mjs';
import { buildDevPaks } from './devPaks.mjs';
import { pakKeyStatements } from './pakKey.mjs';
import { resolvePerry } from '../../builder/src/perryDir.ts';
import { getProjectId } from './projectId.mjs';
import {
  findUsedUiComponents,
  loadScenesStatement,
  readProjectScenes,
  uiComponentStatements,
} from '../../builder/src/projectScenes.ts';
import { readProjectFonts, startWithFontsStatements } from '../../builder/src/projectFonts.ts';
import { titleBarIconSource } from './titleBarIcon.ts';
import { readProjectTheme, themeStatements } from './projectTheme.mjs';
import { renameFetchImports } from './renameFetchImports.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(scriptDir, '..');
const pkgsDir = path.resolve(appDir, '..');
const repoRoot = path.resolve(pkgsDir, '..');

/** Packages that are not part of the engine (React apps). */
const NON_ENGINE_PACKAGES = new Set(['app', 'ui', 'website']);
const SKIPPED_DIRS = new Set(['node_modules', '.periberri', '.periberri-studio', 'dist', 'target', '.git']);

function copyTree(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    if (SKIPPED_DIRS.has(entry.name)) continue;
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dst);
    else if (entry.isFile()) fs.copyFileSync(src, dst);
  }
}

function listFiles(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listFiles(full, out);
    else out.push(full);
  }
  return out;
}

function importVite() {
  const appRequire = createRequire(path.join(appDir, 'package.json'));
  return import(pathToFileURL(appRequire.resolve('vite')).href);
}

/** Only for `.ts` files, because the others lose their types, which is what Perry gets wrong. */
async function renameFetchImportsIn(dir) {
  const { parseSync } = await importVite();
  for (const file of listFiles(dir)) {
    if (!file.endsWith('.ts')) continue;
    const source = fs.readFileSync(file, 'utf8');
    const rewritten = renameFetchImports(source, file, parseSync);
    if (rewritten !== source) fs.writeFileSync(file, rewritten);
  }
}

/**
 * Declares the types that `source` exports again as `any`, for the code that `transformJsxFiles` took them from. Perry
 * refuses an `import type` of a name that the other file does not export.
 */
function declareExportedTypes(source, file, parseSync) {
  return parseSync(file, source)
    .program.body.filter(({ type, declaration }) => type === 'ExportNamedDeclaration' && /^TS(Interface|TypeAlias)Declaration$/.test(declaration?.type))
    .map(({ declaration }) => `export type ${declaration.id.name} = any;\n`)
    .join('');
}

async function transformJsxFiles(dir) {
  const { parseSync, transformWithOxc } = await importVite();
  for (const file of listFiles(dir)) {
    if (!file.endsWith('.tsx')) continue;
    const source = fs.readFileSync(file, 'utf8');
    const result = await transformWithOxc(source, file, {
      lang: 'tsx',
      target: 'es2024',
      jsx: { runtime: 'automatic', importSource: '@periberri/gui', development: false },
      sourcemap: false,
    });
    fs.writeFileSync(file, result.code + declareExportedTypes(source, file, parseSync));
  }
}

/** The key of `target` in the `targets` of a crate's `package.json`. Perry has one for iPhones and their simulator. */
function nativeTargetKey(target) {
  return target === 'ios-simulator' ? 'ios' : target;
}

/** Puts the package of a Rust crate into the staged `node_modules/`. */
function addNativePackage(from, to, target) {
  const { targets } = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8')).perry.nativeLibrary;
  if (targets[nativeTargetKey(target)].prebuilt) {
    // Perry writes `perry.lock` into the folder that holds all sources, which a link out of here can make `/`.
    copyTree(from, to);
    return;
  }
  // Perry builds the crate in place and reuses its target/ cache.
  // A junction, because Windows lets only administrators and developers make other links. Elsewhere the type is ignored.
  fs.symlinkSync(from, to, 'junction');
}

/** Whether any source of the staged project imports `@periberri/gui`. */
function usesGui(projectCopy) {
  return listFiles(projectCopy).some(
    (candidate) =>
      /(?<!\.test)\.tsx?$/.test(candidate) &&
      /from\s*['"]@periberri\/gui(\/jsx-runtime)?['"]/.test(fs.readFileSync(candidate, 'utf8')),
  );
}

/** Turns `import text from './file?raw'` into an import of a module with the text, because Perry knows no `?raw`. */
function inlineRawImports(projectCopy) {
  for (const file of listFiles(projectCopy)) {
    if (!/\.tsx?$/.test(file)) continue;
    const source = fs.readFileSync(file, 'utf8');
    const rewritten = source.replace(/(\bfrom\s*['"])(\.[^'"]*)\?raw(?=['"])/g, (_, before, specifier) => {
      const text = fs.readFileSync(path.resolve(path.dirname(file), specifier), 'utf8');
      fs.writeFileSync(path.resolve(path.dirname(file), `${specifier}.raw.ts`), `export default ${JSON.stringify(text)};\n`);
      return `${before}${specifier}.raw.ts`;
    });
    if (rewritten !== source) fs.writeFileSync(file, rewritten);
  }
}

/**
 * Turns `import CrewWorker from './crew.worker.ts?worker&inline'` into an import of a class that starts the file as a
 * thread, and gives the file the `onmessage` and `postMessage` of a browser's worker. Perry knows no `?worker`, and only
 * its `node:worker_threads` works. Messages with `periberriTrace` make the thread take part in a trace, and stay out of the
 * sight of the game.
 */
function inlineWorkerImports(projectCopy) {
  const workers = new Set();
  for (const file of listFiles(projectCopy)) {
    if (!/\.tsx?$/.test(file)) continue;
    const source = fs.readFileSync(file, 'utf8');
    const rewritten = source.replace(/(\bfrom\s*['"])(\.[^'"]*)\?worker&inline(?=['"])/g, (_, before, specifier) => {
      workers.add(path.resolve(path.dirname(file), specifier));
      return `${before}${specifier}.start.ts`;
    });
    if (rewritten !== source) fs.writeFileSync(file, rewritten);
  }
  for (const worker of workers) {
    fs.writeFileSync(
      `${worker}.start.ts`,
      `import { Worker as Thread } from 'node:worker_threads';
import { addTraceThread } from '@periberri/hal';

let started = 0;

export default class {
  onmessage: ((event: { data: any }) => void) | null = null;
  private answerTrace: ((tracks: any) => void) | null = null;
  private readonly leaveTraces: () => void;
  private readonly thread = new Thread(new URL(${JSON.stringify(`./${path.basename(worker)}`)}, import.meta.url));

  constructor() {
    this.thread.on('message', (data: any) => {
      if (data?.periberriTrace) this.answerTrace?.(data.periberriTrace);
      else this.onmessage?.({ data });
    });
    this.thread.on('error', (error: any) => console.error(error));
    const name = \`${path.basename(worker)} \${++started}\`;
    this.leaveTraces = addTraceThread({
      start: () => this.thread.postMessage({ periberriTrace: 'start', name }),
      stop: () =>
        new Promise((resolve) => {
          this.answerTrace = resolve;
          this.thread.postMessage({ periberriTrace: 'stop' });
        }),
    });
  }

  postMessage(message: any, transfer: any[] = []): void {
    this.thread.postMessage(message, transfer);
  }

  terminate(): void {
    this.leaveTraces();
    void this.thread.terminate();
  }
}
`,
    );
    fs.writeFileSync(
      worker,
      `import { parentPort } from 'node:worker_threads';
import * as periberriHal from '@periberri/hal';
const periberriMessageSpan = periberriHal.registerSpan('onmessage');
let onmessage: any = null;
const postMessage = (message: any, options: any[] | { transfer?: any[] } = []): void =>
  parentPort!.postMessage(message, Array.isArray(options) ? options : (options.transfer ?? []));
parentPort!.on('message', (data: any) => {
  if (data?.periberriTrace === 'start') return periberriHal.startTrace(data.name);
  if (data?.periberriTrace === 'stop') {
    return void periberriHal.stopTrace().then((tracks: any) => parentPort!.postMessage({ periberriTrace: tracks }));
  }
  periberriHal.beginSpan(periberriMessageSpan);
  onmessage?.({ data });
  periberriHal.endSpan(periberriMessageSpan);
});
${fs.readFileSync(worker, 'utf8')}`,
    );
  }
}

/** The folders of a game that runs from the project: its fresh `.pak` files, and saves kept out of the player's own. */
function previewFolders(pakDir, projectDir) {
  return {
    imports: '',
    pakDir: JSON.stringify(pakDir),
    saveDir: JSON.stringify(path.join(projectDir, '.periberri/saves')),
  };
}

/** The folders of a built game, which the player may start from anywhere. */
function builtFolders(pakSource, target, id) {
  const appDir = 'path.dirname(process.execPath)';
  const besideApp = target === 'macos' ? `path.join(${appDir}, '../Resources')` : appDir;
  const appData = {
    ios: "path.join(os.homedir(), 'Library/Application Support')",
    macos: "path.join(os.homedir(), 'Library/Application Support')",
    windows: "process.env.APPDATA ?? path.join(os.homedir(), 'AppData/Roaming')",
    // `||`, because the XDG Base Directory Specification takes an empty variable for one that is not set.
    linux: "process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share')",
  }[nativeTargetKey(target)];
  return {
    imports: "import os from 'node:os';\nimport path from 'node:path';\n",
    pakDir: pakSource === 'embedded' ? "'$perryfs/dist'" : besideApp,
    saveDir: `path.join(${appData}, ${JSON.stringify(id)}, 'saves')`,
  };
}

/**
 * Gives the game the devtools that F12 opens. They read the logs that `start_preview_process` of the Studio writes, and
 * save traces in the project.
 */
function devtoolsStatements(stageDir, projectDir) {
  const logPaths = { stdout: path.join(stageDir, 'stdout.log'), stderr: path.join(stageDir, 'stderr.log') };
  return {
    imports: "import { createDevtools } from './devtools/devtools.tsx';\n",
    hooks: `createDevtools(game, hal, ${JSON.stringify(logPaths)}, ${JSON.stringify(path.join(projectDir, '.periberri/traces'))})`,
  };
}

/** Source that runs the game with a title bar of its own, over `inner`. Phones have none. */
function titleBarStatements(root, target, manifest, inner) {
  if (target.startsWith('ios')) return { imports: '', inset: '0', run: `game.run(hal${inner ? `, ${inner}` : ''});` };
  const { display, bundle } = decodeProjectManifest(manifest);
  const options = `{ system: ${JSON.stringify(nativeTargetKey(target))}, isImmersive: ${display.desktop.titleBar === 'immersive'} }`;
  return {
    imports: "import { createGameTitleBar, titleBarInset } from './titlebar/gameTitleBar.tsx';\n",
    inset: `titleBarInset(${options})`,
    run: `game.run(hal, createGameTitleBar(hal, periberriWgpuBindings, { ...${options}, icon: ${titleBarIconSource(root, bundle?.icon)} }${inner ? `, ${inner}` : ''}));`,
  };
}

function bootstrapSource(entryImport, title, withGui, manifest, scenes, components, theme, fonts, folders, pakKey, devtools, titleBar) {
  const { imports: fontImports, start } = startWithFontsStatements(fonts, titleBar.run);
  const guiImports = withGui
    ? `import { installNativeGui } from '@periberri/gui';
import { periberriGuiBindings } from '@periberri/gui-native';
`
    : '';
  const guiInstall = withGui ? 'installNativeGui(periberriGuiBindings);\n' : '';
  const { display } = decodeProjectManifest(manifest);
  return `${folders.imports}import { createNativeHal } from '@periberri/hal/native';
import { periberriAudioBindings } from '@periberri/audio-native';
import { periberriFetchBindings } from '@periberri/fetch-native';
import { periberriWgpuBindings } from '@periberri/wgpu-native';
${guiImports}${components.imports}${theme.imports}${fontImports}${pakKey?.imports ?? ''}${devtools?.imports ?? ''}${titleBar.imports}import game from ${JSON.stringify(entryImport)};

${pakKey?.apply ?? ''}${guiInstall}const hal = createNativeHal({
  ffi: { ...periberriWgpuBindings, ...periberriAudioBindings, ...periberriFetchBindings },
  width: 1280,
  height: 720,
  aspectRatio: ${parseAspectRatio(display.desktop.aspectRatio) ?? 0},
  letterboxColor: ${display.desktop.letterboxColor.replace('#', '0x')},
  titleBarInset: ${titleBar.inset},
  title: ${JSON.stringify(title)},
  pakDir: ${folders.pakDir},
  saveDir: ${folders.saveDir},
});
${setLocalesStatement(decodeProjectManifest(manifest))}
${loadScenesStatement(scenes)}
${components.apply}
${theme.apply}
${start}
`;
}

/** Refuses games that reach for the HAL of browsers, because Perry would compile them into a program that cannot draw. */
function assertNoWebHal(projectCopy) {
  const file = listFiles(projectCopy).find(
    (candidate) =>
      /(?<!\.test)\.tsx?$/.test(candidate) &&
      /from\s*['"]@periberri\/hal\/web['"]/.test(fs.readFileSync(candidate, 'utf8')),
  );
  if (!file) return;
  throw new Error(
    `${path.relative(projectCopy, file)} imports @periberri/hal/web, which exists only in browsers. Use the app.hal that the game is given; GpuCanvas of @periberri/gui draws on it like a canvas.`,
  );
}

export async function stageNativeProject(projectDir, target, pakSource) {
  const root = path.resolve(projectDir);
  const wgpuDir = path.join(repoRoot, 'native', 'periberri-wgpu');
  const { targets } = JSON.parse(fs.readFileSync(path.join(wgpuDir, 'package.json'), 'utf8')).perry.nativeLibrary;
  // Perry reports success for some undeclared targets and leaves out the wgpu library.
  if (!Object.hasOwn(targets, nativeTargetKey(target))) {
    throw new Error(`Native builds support ${Object.keys(targets).join(', ')}, not "${target}".`);
  }
  const manifestPath = path.join(root, MANIFEST_FILE);
  if (!fs.existsSync(manifestPath)) {
    throw new Error(`${root} has no ${MANIFEST_FILE}`);
  }
  const manifest = parseManifestYaml(fs.readFileSync(manifestPath, 'utf8'));
  const entryRel = typeof manifest.entryScript === 'string' ? manifest.entryScript : '';
  if (!entryRel) {
    throw new Error(`${MANIFEST_FILE} has no "entryScript". It names the module that exports default defineGame({ ... }).`);
  }
  if (!fs.existsSync(path.join(root, entryRel))) {
    throw new Error(`entryScript ${entryRel} does not exist`);
  }

  const { parseSync } = await importVite();
  const settings = decodeProjectManifest(manifest);
  const cacheDir = resolveBuildCacheDir(root, settings);
  const perry = resolvePerry(root, settings);
  checkGameGlobals(path.join(root, entryRel), root, parseSync, undefined, cacheDir);

  const stageDir = path.join(root, '.periberri', 'native-build');
  const scopeDir = path.join(stageDir, 'node_modules', '@periberri');
  fs.rmSync(path.join(stageDir, 'project'), { recursive: true, force: true });
  fs.rmSync(path.join(stageDir, 'devtools'), { recursive: true, force: true });
  fs.rmSync(path.join(stageDir, 'titlebar'), { recursive: true, force: true });
  fs.rmSync(scopeDir, { recursive: true, force: true });
  copyTree(root, path.join(stageDir, 'project'));
  const isPreview = pakSource === 'preview';
  if (isPreview) copyTree(path.join(scriptDir, 'nativeDevtools'), path.join(stageDir, 'devtools'));
  const hasTitleBar = !target.startsWith('ios');
  if (hasTitleBar) copyTree(path.join(scriptDir, 'nativeTitleBar'), path.join(stageDir, 'titlebar'));
  assertNoWebHal(path.join(stageDir, 'project'));
  fs.mkdirSync(scopeDir, { recursive: true });
  for (const entry of fs.readdirSync(pkgsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || NON_ENGINE_PACKAGES.has(entry.name)) continue;
    if (!fs.existsSync(path.join(pkgsDir, entry.name, 'package.json'))) continue;
    copyTree(path.join(pkgsDir, entry.name), path.join(scopeDir, entry.name));
  }
  addNativePackage(wgpuDir, path.join(scopeDir, 'wgpu-native'), target);
  addNativePackage(path.join(repoRoot, 'native', 'periberri-gui'), path.join(scopeDir, 'gui-native'), target);
  addNativePackage(path.join(repoRoot, 'native', 'periberri-audio'), path.join(scopeDir, 'audio-native'), target);
  addNativePackage(path.join(repoRoot, 'native', 'periberri-fetch'), path.join(scopeDir, 'fetch-native'), target);
  // The WebAssembly build of Yoga does not run in a Perry program.
  fs.renameSync(
    path.join(scopeDir, 'gui', 'src', 'yogaSolver.native.ts'),
    path.join(scopeDir, 'gui', 'src', 'yogaSolver.ts'),
  );
  const halNative = path.join(scopeDir, 'hal', 'src', 'native');
  fs.renameSync(path.join(halNative, 'network.native.ts'), path.join(halNative, 'network.ts'));

  inlineRawImports(path.join(stageDir, 'project'));
  inlineWorkerImports(path.join(stageDir, 'project'));
  await transformJsxFiles(path.join(stageDir, 'project'));
  if (isPreview) await transformJsxFiles(path.join(stageDir, 'devtools'));
  if (hasTitleBar) await transformJsxFiles(path.join(stageDir, 'titlebar'));
  await renameFetchImportsIn(path.join(stageDir, 'project'));
  for (const entry of fs.readdirSync(scopeDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    await transformJsxFiles(path.join(scopeDir, entry.name));
    await renameFetchImportsIn(path.join(scopeDir, entry.name));
  }

  const title = String(manifest.name || path.basename(root));
  const entryImport = `./project/${entryRel.replace(/\\/g, '/').replace(/^\.?\//, '')}`;
  const entry = path.join(stageDir, 'main.ts');
  const theme = readProjectTheme(root);
  const fonts = readProjectFonts(root);
  const scenes = readProjectScenes(root, manifest.entryScene, undefined, cacheDir);
  const usedComponents = findUsedUiComponents(root, scenes, undefined, cacheDir);
  for (const { path: file } of usedComponents) checkGameGlobals(path.join(root, file), root, parseSync, undefined, cacheDir);
  const components = uiComponentStatements(usedComponents, (file) => `./project/${file}`);
  // The theme and the fonts are put in place by the GUI package, and the title bar and the devtools draw with it.
  const withGui = hasTitleBar || isPreview || theme !== null || fonts.length > 0 || usesGui(path.join(stageDir, 'project'));
  let folders;
  if (isPreview) {
    const pakDir = path.join(stageDir, 'paks');
    await buildDevPaks(root, pakDir);
    folders = previewFolders(pakDir, root);
  } else {
    folders = builtFolders(pakSource, target, getProjectId(manifest, root));
  }
  const devtools = isPreview ? devtoolsStatements(stageDir, root) : null;
  const titleBar = titleBarStatements(root, target, manifest, devtools?.hooks ?? null);
  const pakKey = isPreview ? null : pakKeyStatements(root);
  fs.writeFileSync(
    entry,
    bootstrapSource(entryImport, title, withGui, manifest, scenes, components, themeStatements(theme), fonts, folders, pakKey, devtools, titleBar),
  );
  fs.writeFileSync(
    path.join(stageDir, 'package.json'),
    `${JSON.stringify(
      {
        name: 'periberri-native-build',
        private: true,
        type: 'module',
        perry: {
          cacheDir: path.join(cacheDir, 'perry'),
          compilePackages: ['@periberri/*'],
          allow: {
            compilePackages: ['@periberri/*'],
            nativeLibrary: [
              '@periberri/wgpu-native',
              '@periberri/audio-native',
              '@periberri/fetch-native',
              ...(withGui ? ['@periberri/gui-native'] : []),
            ],
          },
        },
      },
      null,
      2,
    )}\n`,
  );
  return { entry, stageDir, title, perry };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.stdout.write(JSON.stringify(await stageNativeProject(...process.argv.slice(2))));
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  }
}

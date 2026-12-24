/**
 * Generic PeriBerri Studio Project Preview Bundler.
 *
 * Compiles ANY PeriBerri project's `entryScript` (named by `periberri.yaml`) together with in-memory
 * editor file overlays (`overlayFiles`) into a self-contained HTML document.
 * The entry must `export default defineGame({ ... })`. The page hands the game the project's scene and
 * prefab files, makes the canvas and the HAL, calls `run(hal)`, and answers Studio's play / pause / step messages.
 * Outside Studio's iframe the same page runs the game on its own, so Web builds reuse it.
 *
 * Used by:
 * 1. `pkgs/app/vite.config.ts` dev-server middleware (`/__periberri_preview/compile`)
 * 2. `pkgs/app/src-tauri` CLI/IPC fallback (`node scripts/bundleProjectPreview.mjs` via stdin JSON)
 * 3. Project Web build scripts such as `examples/05-urban-deathmatch/tools/buildWebBundle.mjs`
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolveBuildCacheDir } from '../../builder/src/buildCache.ts';
import { decodeDisplaySettings } from '../../builder/src/displaySettings.ts';
import { hashCode } from '../../builder/src/fileCache.ts';
import { UI_LAYER_FILE_SUFFIX } from '../../builder/src/projectLayout.ts';
import { MANIFEST_FILE, decodeProjectManifest, parseManifestYaml, setLocalesStatement } from '../../builder/src/manifest.ts';
import { listGameImports } from './bundleUiLayers.mjs';
import { reuseBundle } from './cachedBundle.mjs';
import { checkGameGlobals } from './checkGameGlobals.mjs';
import { buildDevPaks } from './devPaks.mjs';
import { ROTATE_PICTURE, gameScreenStyle } from './gameScreen.mjs';
import { pakKeyStatements } from './pakKey.mjs';
import { listModuleExports } from './moduleExports.mjs';
import { getProjectId } from './projectId.mjs';
import { readProjectFonts, startWithFontsStatements } from '../../builder/src/projectFonts.ts';
import {
  findUsedUiComponents,
  listProjectFiles,
  loadScenesStatement,
  readProjectScenes,
  uiComponentStatements,
} from '../../builder/src/projectScenes.ts';
import { readProjectTheme, themeStatements } from './projectTheme.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(scriptDir, '..');
const pkgsDir = path.resolve(appDir, '..');
const repoRoot = path.resolve(pkgsDir, '..');

/** The name that stack traces give a script of the page, so their positions count from the script's start. */
const sourceUrlOf = (name) => `periberri-${name}.js`;
/** The id of the element that carries the source map of a script inside the page. */
const sourceMapIdOf = (name) => `periberri-source-map-${name}`;

/**
 * The scripts of a preview, in the order they run. Inline scripts cannot import each other, so "engine" and "game"
 * each hand their modules to those after them through `globalThis.__PERIBERRI_PARTS__`.
 */
const PREVIEW_PARTS = ['engine', 'game', 'boot'];
/** What the boot code imports for the entry module of the game when that is in a script of its own. */
const GAME_PART_ID = 'periberri:game';
/** The part of the boot code that takes edited UI layers. A page for players has none, and no scripts to link them with. */
const REPLACE_UI_LAYERS = `/** Puts edited UI layers in place of the running ones. Studio builds the preview anew for one that cannot be. */
async function replaceUiLayers(layers) {
  const { modules, layers: known } = globalThis.__PERIBERRI_PARTS__;
  for (const { path, name, code } of layers) {
    // No scene lists it and no other layer has it, so nothing shows it.
    if (!known.includes(name) && !(path in modules)) continue;
    const url = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    try {
      const module = await import(/* @vite-ignore */ url);
      modules[path] = module;
      if (known.includes(name)) getInspector('gui')?.replaceUiComponent(name, module[name]);
    } catch (err) {
      console.warn(path + ' needs a new build of the preview. ' + err.message);
      postToStudio({ type: 'periberri:preview-stale' });
      return;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  // Studio waits for the elements of the new layers.
  requestAnimationFrame(() => {
    postedUi = '';
    postUi();
  });
}
`;
const ENGINE_SPECIFIER = /^@periberri\//;

/** Files that Vite takes settings from without telling. */
const CONFIG_FILES = ['package.json', 'tsconfig.json', 'tsconfig.base.json', '.env', '.env.local', '.env.production', '.env.production.local'];
const STYLE_FILE = /\.(?:css|less|sass|scss|styl|stylus|pcss|postcss|sss)(?:\?|$)/;

/** How a game imports a worker, which Vite then puts inside the page's one script. */
const WORKER_QUERY = '?worker&inline';

let cachedVite = null;
async function importVite() {
  const appRequire = createRequire(path.join(appDir, 'package.json'));
  cachedVite ??= await import(pathToFileURL(appRequire.resolve('vite')).href);
  return cachedVite;
}

/**
 * The parts of a bundle's source map that the preview needs, with each source as a path inside the project. Sources
 * outside it, such as the engine's packages, start with `../`.
 */
function projectRelativeSourceMap(map, buildRoot, projectDir) {
  const outDir = path.resolve(buildRoot, 'dist');
  return {
    version: map.version,
    names: map.names,
    mappings: map.mappings,
    sources: map.sources.map((source) =>
      path.relative(projectDir, path.resolve(outDir, source)).replace(/\\/g, '/'),
    ),
  };
}

/** The boot code maps error stacks with it. Projects do not depend on it, so it resolves from Studio. */
const TRACE_MAPPING_ALIAS = {
  find: '@jridgewell/trace-mapping',
  replacement: fileURLToPath(import.meta.resolve('@jridgewell/trace-mapping')),
};

/** How the engine's packages resolve, which projects do not install. */
const ENGINE_ALIASES = [
  { find: '@periberri/gui/jsx-runtime', replacement: path.resolve(pkgsDir, 'gui/src/jsx-runtime.ts') },
  { find: '@periberri/gui/jsx-dev-runtime', replacement: path.resolve(pkgsDir, 'gui/src/jsx-runtime.ts') },
  { find: '@periberri/dialogue/lsp', replacement: path.resolve(pkgsDir, 'dialogue/src/lsp/index.ts') },
  { find: '@periberri/hal/web', replacement: path.resolve(pkgsDir, 'hal/src/web/index.ts') },
  { find: '@periberri/hal/native', replacement: path.resolve(pkgsDir, 'hal/src/native/index.ts') },
  { find: /^@periberri\/core\/([a-z0-9-]+)$/, replacement: path.resolve(pkgsDir, 'core/src/$1.ts') },
  { find: /^@periberri\/([a-z0-9-]+)$/, replacement: path.resolve(pkgsDir, '$1/src/index.ts') },
];

/** The file of a module that a game or a file of the engine names. */
function resolveEngineModule(specifier, importer) {
  if (specifier.startsWith('.')) return path.resolve(path.dirname(importer), specifier);
  const alias = ENGINE_ALIASES.find(({ find }) => (typeof find === 'string' ? find === specifier : find.test(specifier)));
  return specifier.replace(alias.find, alias.replacement);
}

/** What decides how a bundle comes out besides its sources. */
const CODE_FILES = [
  ...['bundleProjectPreview.mjs', 'checkGameGlobals.mjs', 'moduleExports.mjs'].map((file) => path.join(scriptDir, file)),
  createRequire(path.join(appDir, 'package.json')).resolve('vite/package.json'),
];

/** A module whose default export starts `code` as a worker. */
function inlineWorkerSource(code) {
  return `const blob = new Blob(['URL.revokeObjectURL(import.meta.url);', ${JSON.stringify(code)}], { type: 'text/javascript;charset=utf-8' });
export default function InlineWorker(options) {
  return new Worker(URL.createObjectURL(blob), { type: 'module', name: options?.name });
}`;
}

function normalizeRel(p) {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/^\.?\//, '');
}

const readFileIfAny = (file) => (fs.statSync(file, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(file) : undefined);

/** Vite writes module paths with forward slashes on every system. */
const toModuleId = (file) => file.replaceAll('\\', '/');

/**
 * Lets Studio silence a paused game. Games may open an AudioContext of their own, so every context of the page is
 * watched. While the game is paused, a context stays suspended, and a `resume()` of the game waits for the pause to end.
 * It runs before the bundle, so that no module of the game gets hold of the browser's own class.
 */
const AUDIO_PAUSE_SOURCE = `(() => {
  const Native = globalThis.AudioContext;
  const contexts = new Set();
  let paused = false;
  let resumeAll = [];
  globalThis.__PERIBERRI_SET_AUDIO_PAUSED__ = (next) => {
    if (next === paused) return;
    paused = next;
    if (paused) {
      for (const context of contexts) if (context.state === 'running') context.hold();
      return;
    }
    const waiting = resumeAll;
    resumeAll = [];
    for (const resume of waiting) resume();
  };
  if (!Native) return;
  globalThis.AudioContext = class AudioContext extends Native {
    constructor(options) {
      super(options);
      contexts.add(this);
      if (paused) this.hold();
    }
    hold() {
      resumeAll.push(() => void super.resume());
      void super.suspend();
    }
    resume() {
      if (!paused) return super.resume();
      return new Promise((resolve, reject) => {
        resumeAll.push(() => super.resume().then(resolve, reject));
      });
    }
    close() {
      contexts.delete(this);
      return super.close();
    }
  };
})();`;

/**
 * Resolves `projectDir` and `entryScript`, packs the assets into `.periberri/preview/` unless `packAssets` is false,
 * bundles with Vite in-memory (`write: false`) what changed since the last call,
 * and returns `{ html, entryScript, resolvedProjectDir }`.
 */
export async function bundleProjectPreview({
  projectDir,
  entryScript,
  overlayFiles = [],
  minify = false,
  packAssets = true,
}) {
  const rawDir = String(projectDir || '.periberri-studio/projects/untitled').trim();
  const resolvedProjectDir = path.isAbsolute(rawDir)
    ? path.normalize(rawDir)
    : path.resolve(repoRoot, rawDir);

  // Map normalized absolute file paths -> in-memory editor content
  const overlayByAbs = new Map();
  const overlayByRel = new Map();
  for (const item of overlayFiles) {
    if (!item || typeof item.path !== 'string' || typeof item.content !== 'string') {
      continue;
    }
    const rel = normalizeRel(item.path);
    if (!rel) continue;
    const abs = toModuleId(path.resolve(resolvedProjectDir, rel));
    overlayByAbs.set(abs, item.content);
    overlayByRel.set(rel, item.content);
  }

  // Read periberri.yaml (from overlay first, then disk) if entryScript wasn't explicitly specified
  let manifestEntry = entryScript ? normalizeRel(entryScript) : '';
  let entryScene;
  let cacheDir = null;
  let display = decodeDisplaySettings(undefined);
  let projectTitle = path.basename(resolvedProjectDir);
  let projectId = getProjectId(undefined, resolvedProjectDir);
  const manifestRaw =
    overlayByRel.get(MANIFEST_FILE) ??
    (fs.existsSync(path.join(resolvedProjectDir, MANIFEST_FILE))
      ? fs.readFileSync(path.join(resolvedProjectDir, MANIFEST_FILE), 'utf8')
      : null);
  if (manifestRaw) {
    try {
      const parsed = parseManifestYaml(manifestRaw);
      if (!manifestEntry && typeof parsed.entryScript === 'string') {
        manifestEntry = normalizeRel(parsed.entryScript);
      }
      entryScene = parsed.entryScene;
      const manifest = decodeProjectManifest(parsed);
      cacheDir = resolveBuildCacheDir(resolvedProjectDir, manifest);
      display = manifest.display;
      projectId = getProjectId(parsed, resolvedProjectDir);
      if (typeof parsed.name === 'string' && parsed.name.trim()) {
        projectTitle = parsed.name.trim();
      }
    } catch {
      // Ignore malformed JSON while editing
    }
  }

  if (!manifestEntry) {
    throw new Error(`${MANIFEST_FILE} has no "entryScript". It names the module that exports default defineGame({ ... }).`);
  }
  if (!overlayByRel.has(manifestEntry) && !fs.existsSync(path.resolve(resolvedProjectDir, manifestEntry))) {
    throw new Error(`entryScript ${manifestEntry} does not exist in ${resolvedProjectDir}`);
  }

  let pakError = '';
  if (packAssets && fs.existsSync(path.join(resolvedProjectDir, MANIFEST_FILE))) {
    try {
      await buildDevPaks(resolvedProjectDir, path.join(resolvedProjectDir, '.periberri/preview'));
    } catch (err) {
      // A game that needs no packed asset still runs, for example while a script is half-written.
      pakError = err.message;
    }
  }

  const absEntryPath = toModuleId(path.resolve(resolvedProjectDir, manifestEntry));
  const buildRoot = fs.existsSync(resolvedProjectDir) ? resolvedProjectDir : appDir;

  const scenes = readProjectScenes(resolvedProjectDir, entryScene, overlayByRel, cacheDir);
  const usedComponents = findUsedUiComponents(resolvedProjectDir, scenes, overlayByRel, cacheDir);
  const absPathOf = (file) => toModuleId(path.resolve(resolvedProjectDir, file));
  const components = uiComponentStatements(usedComponents, absPathOf);
  const theme = themeStatements(readProjectTheme(resolvedProjectDir, overlayByRel));
  const fonts = startWithFontsStatements(readProjectFonts(resolvedProjectDir), 'game.run(hal);');
  const savedManifest = path.join(resolvedProjectDir, MANIFEST_FILE);
  // The packs are made from the files on disk, so a language that is not saved yet has none.
  const locales = fs.existsSync(savedManifest)
    ? setLocalesStatement(decodeProjectManifest(parseManifestYaml(fs.readFileSync(savedManifest, 'utf8'))))
    : '';
  // A preview packs its own assets, which are not encrypted.
  const pakKey = packAssets ? { imports: '', apply: '' } : pakKeyStatements(resolvedProjectDir);

  const { orientation } = display.mobile;
  const bootSource = `
import { TraceMap, originalPositionFor } from '@jridgewell/trace-mapping';
import { createWebHal } from '@periberri/hal/web';
import { OverviewCamera, getLastSurfaceDraw, hasSpriteRects, outlineEntity, pickEntities } from '@periberri/render';
import { enableInspection, getInspector } from '@periberri/core';
${orientation === 'any' ? '' : `import { lockOrientationInFullscreen } from ${JSON.stringify(toModuleId(path.join(scriptDir, 'gameScreen.mjs')))};\n`}${theme.imports}${fonts.imports}${pakKey.imports}${minify ? components.imports : ''}import * as EntryModule from ${JSON.stringify(minify ? absEntryPath : GAME_PART_ID)};

const ENTRY = ${JSON.stringify(manifestEntry)};
// Read through the namespace, so that an entry without a default export still builds and gets a clear message.
const game = EntryModule.default;
const STATS_INTERVAL_MS = 500;
const SAMPLE_ROWS = 5;

function postToStudio(payload) {
  try {
    if (window.parent && window.parent !== window) {
      window.parent.postMessage(payload, '*');
    }
  } catch {
    // ignore cross-frame errors
  }
}

const sourceMaps = new Map();

/** The source map of a script of this page, or null when the page has none for it. */
function getSourceMap(name) {
  if (!sourceMaps.has(name)) {
    const mapJson = document.getElementById('${sourceMapIdOf('')}' + name)?.textContent;
    sourceMaps.set(name, mapJson ? new TraceMap(JSON.parse(mapJson)) : null);
  }
  return sourceMaps.get(name);
}

/**
 * Rewrites the positions in the page's scripts that \`stack\` names to the files they came from. \`location\` is the first
 * of them in the project's own files, which Studio can open.
 */
function mapStack(stack) {
  let location = null;
  const text = stack.replace(/${sourceUrlOf('([a-z]+)').replace('.', '\\.')}:(\\d+):(\\d+)/g, (whole, name, line, column) => {
    const sourceMap = getSourceMap(name);
    if (!sourceMap) return whole;
    const pos = originalPositionFor(sourceMap, { line: Number(line), column: Number(column) - 1 });
    if (pos.source === null) return whole;
    const place = { file: pos.source, line: pos.line, column: pos.column + 1 };
    if (location === null && !place.file.startsWith('../') && !place.file.startsWith('__periberri_')) location = place;
    return place.file + ':' + place.line + ':' + place.column;
  });
  return { text, location };
}

/** Tells Studio that the game failed, with the stack pointing into the project's files. */
function reportError(message, stack) {
  const mapped = mapStack(String(stack || message));
  postToStudio({ type: 'periberri:preview-error', message, stack: mapped.text, location: mapped.location });
}

// Forward console & runtime errors to PeriBerri Studio Console dock
for (const level of ['log', 'info', 'warn', 'error']) {
  const orig = console[level].bind(console);
  console[level] = (...args) => {
    orig(...args);
    const text = args
      .map((a) => {
        if (a instanceof Error) return mapStack(a.stack || a.message).text;
        if (typeof a === 'string') return a;
        try {
          return JSON.stringify(a);
        } catch {
          return String(a);
        }
      })
      .join(' ');
    postToStudio({ type: 'periberri:preview-log', level, message: text });
  };
}

window.addEventListener('error', (ev) => {
  reportError(ev.error?.message || ev.message || 'Runtime error', ev.error?.stack);
});

window.addEventListener('unhandledrejection', (ev) => {
  reportError(String(ev.reason?.message || ev.reason || 'Unhandled promise rejection'), ev.reason?.stack);
});

// Expose Tauri cursor-lock bridge inside iframe by forwarding to parent Studio frame
if (!window.__TAURI_INTERNALS__) {
  window.__TAURI_INTERNALS__ = {
    invoke(cmd, args) {
      if (cmd === 'set_cursor_lock') {
        postToStudio({ type: 'periberri:preview-cursor-lock', args });
        return Promise.resolve(true);
      }
      return Promise.reject(new Error('Unsupported preview IPC: ' + cmd));
    },
  };
}

function showFailure(message, error) {
  const notice = document.createElement('p');
  notice.textContent = message;
  notice.style.cssText = 'margin:0;padding:24px;font:600 14px system-ui, sans-serif;color:#b91c1c;';
  appRoot.replaceChildren(notice);
  reportError(message, error?.stack);
}

/** Copies the store's resources and a few rows of each table into plain data for the World State panel. */
function snapshotWorld(store) {
  return {
    tick: store.tick,
    entityCount: store.entityCount,
    resources: store.listResources().map((res) => ({
      name: res.def.name,
      changedTick: store.getChangedTick(res.def),
      values: { ...res.get() },
    })),
    tables: store.listTables().map((table) => {
      const rows = [];
      for (let i = 0; i < Math.min(table.count, SAMPLE_ROWS); i++) {
        const entity = table.entities[i];
        rows.push({ entity, values: table.get(entity) });
      }
      return {
        name: table.def.name,
        count: table.count,
        changedTick: table.changedTick,
        rows,
      };
    }),
  };
}

/** What scenes of this game may be made of, for the Inspector. */
function describeVocabulary() {
  const describe = (def, kind, use) => ({
    name: def.name,
    kind,
    use,
    fields: def.fields.map(({ name, spec }) => ({ name, value: spec.default, min: spec.min, max: spec.max })),
  });
  return [
    ...game.tables
      .filter((def) => !game.behaviors.some(({ stateTable }) => stateTable === def))
      .map((def) => describe(def, 'component', [])),
    ...game.behaviors.map((behavior) =>
      describe(behavior.stateTable, 'behavior', behavior.requiredTableList.map((def) => def.name)),
    ),
  ];
}

/** Looks at the paused game from above. It draws over the picture of the game, and takes the input meant for it. */
class Overview {
  view = new OverviewCamera();
  on = false;
  held = new Set();
  lastDrawAt = 0;

  constructor(canvas, entityPicker) {
    // Registered before the HAL's own listeners, which then hear nothing of what is stopped here.
    const listen = (type, handle) =>
      window.addEventListener(
        type,
        (ev) => {
          if (!this.on) return;
          handle(ev);
          ev.stopImmediatePropagation();
        },
        { capture: true, passive: false },
      );
    listen('pointerdown', (ev) => {
      canvas.setPointerCapture(ev.pointerId);
      window.focus();
      entityPicker.press(ev);
    });
    listen('pointerup', (ev) => entityPicker.release(ev));
    listen('pointermove', (ev) => {
      entityPicker.move(ev);
      if (ev.buttons & 2 || (ev.buttons & 1 && ev.shiftKey)) this.view.orbit(ev.movementX, ev.movementY);
      else if (ev.buttons & 5) this.view.drag(ev.movementX, ev.movementY, canvas.clientHeight);
    });
    for (const type of ['mousedown', 'mousemove', 'click', 'dblclick']) listen(type, () => {});
    listen('contextmenu', (ev) => ev.preventDefault());
    listen('wheel', (ev) => {
      ev.preventDefault();
      // A pinch on a trackpad comes as a wheel with ctrlKey, in much smaller steps.
      this.view.zoom(Math.exp(ev.deltaY * (ev.ctrlKey ? 0.01 : 0.0015)));
    });
    listen('keydown', (ev) => {
      if (!ev.metaKey && !ev.ctrlKey) this.held.add(ev.code);
    });
    // The game still hears releases, or it would go on with a key that was down when the overview opened.
    window.addEventListener('keyup', (ev) => this.held.delete(ev.code), true);
    window.addEventListener('blur', () => this.held.clear());
  }

  set(on) {
    const drawn = getLastSurfaceDraw();
    if (on === this.on || (on && !drawn)) return;
    this.on = on;
    this.held.clear();
    if (on) this.view.riseFrom(drawn.camera);
  }

  /** Draws the scene that the game has just drawn, without its fog, which would hide the ground from this high. */
  draw() {
    const now = performance.now();
    const seconds = Math.min(0.1, (now - this.lastDrawAt) / 1000);
    this.lastDrawAt = now;
    const drawn = getLastSurfaceDraw();
    if (!this.on || !drawn) return;
    const axis = (plus, minus) =>
      Number(plus.some((code) => this.held.has(code))) - Number(minus.some((code) => this.held.has(code)));
    const right = axis(['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft']);
    const forward = axis(['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']);
    if (right || forward) this.view.glide(right * seconds, forward * seconds);
    const { renderer, scene } = drawn;
    const { fog } = scene;
    scene.fog = null;
    renderer.render(scene, this.view.camera);
    scene.fog = fog;
  }
}

const INSPECT_INTERVAL_MS = 100;
let inspected = null;
let inspectedAt = 0;

/** Sends Studio what the world holds about the entity its Inspector shows. \`rows\` is null when the entity is not there. */
function postInspected() {
  if (inspected === null || performance.now() - inspectedAt < INSPECT_INTERVAL_MS) return;
  inspectedAt = performance.now();
  const entity = game.scene?.byPath.get(inspected);
  let rows = null;
  if (entity !== undefined && game.store.isAlive(entity)) {
    rows = {};
    for (const table of game.store.listTables()) {
      if (table.def.isPrivate || !table.has(entity)) continue;
      // Scenes name a behavior, whose state may be in a table of another name.
      const behavior = game.behaviors.find(({ stateTable }) => stateTable === table.def);
      rows[behavior?.name ?? table.def.name] = table.get(entity);
    }
  }
  postToStudio({ type: 'periberri:preview-entity', path: inspected, rows });
}

let editProblem = '';

/** Shows an edit of the open scene in the running game. A drag sends many edits, so a problem is told once. */
function editScene(sceneJson) {
  try {
    game.editScene(JSON.parse(sceneJson));
    editProblem = '';
  } catch (err) {
    if (editProblem === err.message) return;
    editProblem = err.message;
    console.warn('The game does not show the last edit of the scene. ' + err.message);
  }
}

${minify ? '' : REPLACE_UI_LAYERS}
/** Dresses the running game in an edited theme. */
function setTheme(themeJson) {
  try {
    getInspector('gui')?.setProjectTheme(JSON.parse(themeJson));
  } catch (err) {
    console.warn(err.message);
  }
}

let postedUi = '';

/** Tells Studio which theme values and UI layers the game uses, when that has changed. */
function postUi() {
  const gui = getInspector('gui');
  if (!gui) return;
  const describeField = ({ name, spec }) => ({ name, value: spec.default, min: spec.min, max: spec.max });
  const ui = {
    presets: gui.presets,
    theme: gui.listThemeReads(),
    layers: gui.listLayers().map(({ id, fields }) => ({ id, fields: fields.map(describeField) })),
  };
  const elements = keepProjectElements(gui.describeElements());
  const json = JSON.stringify([ui, elements]);
  if (json === postedUi) return;
  postedUi = json;
  postToStudio({ type: 'periberri:preview-ui', ui, elements });
}

/** The elements that the code of the project has written, without those inside the components of the engine. */
function keepProjectElements(elements) {
  return elements.flatMap(({ name, source, id, children }) => {
    const kept = keepProjectElements(children);
    if (!source.fileName.startsWith(PROJECT_DIR)) return kept;
    return [{ name, file: source.fileName.slice(PROJECT_DIR.length), at: source.lineNumber + ':' + source.columnNumber, id, children: kept }];
  });
}

const PROJECT_DIR = ${JSON.stringify(minify ? '' : `${toModuleId(resolvedProjectDir)}/`)};

/** A place in the window as shares of the canvas, or null on the bars beside it. */
function locateOnCanvas(canvas, clientX, clientY) {
  const { left, top, width, height } = canvas.getBoundingClientRect();
  const x = (clientX - left) / width;
  const y = (clientY - top) / height;
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
}

/** Lets the user choose an element of the GUI with a click, and outlines it. */
class ElementPicker {
  on = false;
  selected = null;
  /** The id of an element to select once it is drawn. */
  awaited = null;
  stack = [];
  depth = 0;
  clickedAt = null;
  refreshedAt = 0;

  constructor(canvas, gameScreen) {
    this.canvas = canvas;
    const outline = (color) => {
      const box = document.createElement('div');
      box.style.cssText = 'position:fixed;display:none;box-sizing:border-box;pointer-events:none;border:2px solid ' + color;
      gameScreen.append(box);
      return box;
    };
    this.hoverBox = outline('rgb(56 189 248 / 0.6)');
    this.selectedBox = outline('rgb(56 189 248)');
    const listen = (type, handle) =>
      window.addEventListener(
        type,
        (ev) => {
          if (!this.on) return;
          handle(ev);
          ev.preventDefault();
          ev.stopImmediatePropagation();
        },
        { capture: true, passive: false },
      );
    listen('pointermove', (ev) => this.show(this.hoverBox, this.pick(ev)[0]));
    listen('pointerdown', (ev) => this.click(ev));
    for (const type of ['pointerup', 'mousedown', 'mouseup', 'mousemove', 'click', 'dblclick', 'contextmenu']) listen(type, () => {});
    window.addEventListener(
      'keydown',
      (ev) => {
        if (this.on && ev.key === 'Escape') postToStudio({ type: 'periberri:preview-pick-end' });
      },
      true,
    );
  }

  pick({ clientX, clientY }) {
    const place = locateOnCanvas(this.canvas, clientX, clientY);
    return (place && getInspector('gui')?.pick(place.x, place.y)) ?? [];
  }

  /** Clicking the same place again goes on to what is behind. */
  click(ev) {
    const again = this.clickedAt && Math.hypot(ev.clientX - this.clickedAt.x, ev.clientY - this.clickedAt.y) < 4;
    this.clickedAt = { x: ev.clientX, y: ev.clientY };
    this.stack = this.pick(ev);
    this.depth = again && this.stack.length > 0 ? (this.depth + 1) % this.stack.length : 0;
    this.select(this.stack[this.depth] ?? null, true);
  }

  select(element, byClick) {
    this.selected = element;
    this.show(this.selectedBox, element);
    if (byClick) this.post(element, true);
  }

  selectId(id) {
    this.select(id === null ? null : (getInspector('gui')?.find(id) ?? null), false);
    // An element that was added just now is there after the next frame.
    this.awaited = this.selected ? null : id;
    if (this.selected) this.post(this.selected, false);
  }

  post(element, clicked) {
    if (!element) {
      postToStudio({ type: 'periberri:preview-element', element: null, clicked });
      return;
    }
    const { sources, ...rest } = element;
    const locations = sources
      .filter(({ fileName }) => PROJECT_DIR && fileName.startsWith(PROJECT_DIR))
      .map(({ fileName, lineNumber, columnNumber }) => ({ file: fileName.slice(PROJECT_DIR.length), line: lineNumber, column: columnNumber }));
    postToStudio({ type: 'periberri:preview-element', element: { ...rest, locations }, clicked });
  }

  show(box, element) {
    box.style.display = element ? 'block' : 'none';
    if (!element) return;
    const { left, top, width, height } = this.canvas.getBoundingClientRect();
    const { bounds } = element;
    box.style.left = left + bounds.left * width + 'px';
    box.style.top = top + bounds.top * height + 'px';
    box.style.width = bounds.width * width + 'px';
    box.style.height = bounds.height * height + 'px';
  }

  /** Follows the selected element as it moves and changes. */
  refresh() {
    if (!this.on) this.show(this.hoverBox, null);
    if (this.awaited !== null) this.selectId(this.awaited);
    if (!this.selected || this.selected.id === null) return;
    const element = getInspector('gui')?.find(this.selected.id) ?? null;
    this.show(this.selectedBox, element);
    if (!element || performance.now() - this.refreshedAt < INSPECT_INTERVAL_MS) return;
    this.refreshedAt = performance.now();
    this.post(element, false);
  }
}

/** How far a pointer may move between pressing and releasing a button that still chooses what it is on. */
const CLICK_REACH_PX = 4;
const OUTLINE_COLOR = '#38bdf8';

/**
 * Outlines entities over the picture of the game: the one under the mouse in Studio's Scene Tree, and the selected one
 * while entities can be chosen here. A click then chooses the entity it is on.
 */
class EntityPicker {
  on = false;
  /** Paths in \`MountedScene.byPath\` of what Studio points at and has selected, or null. */
  pointedAt = null;
  selected = null;
  pointer = null;
  pressedAt = null;
  clickedAt = null;
  depth = 0;

  constructor(canvas, gameScreen) {
    this.canvas = canvas;
    this.gameScreen = gameScreen;
    this.layer = document.createElement('canvas');
    this.layer.style.cssText = 'position:fixed;inset:0;width:100%;height:100%;pointer-events:none;';
    const listen = (type, handle) =>
      window.addEventListener(
        type,
        (ev) => {
          if (!this.on) return;
          handle(ev);
          ev.preventDefault();
          ev.stopImmediatePropagation();
        },
        { capture: true, passive: false },
      );
    listen('pointermove', (ev) => this.move(ev));
    listen('pointerdown', (ev) => this.press(ev));
    listen('pointerup', (ev) => this.release(ev));
    for (const type of ['mousedown', 'mouseup', 'mousemove', 'click', 'dblclick', 'contextmenu']) listen(type, () => {});
    document.documentElement.addEventListener('pointerleave', () => (this.pointer = null));
    window.addEventListener(
      'keydown',
      (ev) => {
        if (this.on && ev.key === 'Escape') postToStudio({ type: 'periberri:preview-pick-end' });
      },
      true,
    );
  }

  get camera() {
    return overview.on ? overview.view.camera : (getLastSurfaceDraw()?.camera ?? null);
  }

  move(ev) {
    this.pointer = ev.buttons === 0 ? { x: ev.clientX, y: ev.clientY } : null;
  }

  press(ev) {
    this.pressedAt = ev.button === 0 ? { x: ev.clientX, y: ev.clientY } : null;
  }

  /** Clicking the same place again goes on to what is behind. */
  release(ev) {
    const near = (place) => place && Math.hypot(ev.clientX - place.x, ev.clientY - place.y) < CLICK_REACH_PX;
    if (!near(this.pressedAt)) return;
    this.pressedAt = null;
    const at = { x: ev.clientX, y: ev.clientY };
    const found = this.pick(at);
    this.depth = near(this.clickedAt) && found.length > 0 ? (this.depth + 1) % found.length : 0;
    this.clickedAt = at;
    if (found.length > 0) postToStudio({ type: 'periberri:preview-entity-chosen', path: found[this.depth] });
  }

  pick({ x, y }) {
    const place = game.scene && locateOnCanvas(this.canvas, x, y);
    return place ? pickEntities(game.store, game.scene, this.camera, place.x, place.y) : [];
  }

  /** Draws the outlines again, since the game and its camera move. */
  draw() {
    const { layer } = this;
    const choosing = this.on || overview.on;
    const isNeeded = this.pointedAt !== null || choosing;
    if (isNeeded !== layer.isConnected) {
      if (isNeeded) this.gameScreen.append(layer);
      else layer.remove();
    }
    if (!isNeeded) return;
    const width = Math.round(layer.clientWidth * devicePixelRatio);
    const height = Math.round(layer.clientHeight * devicePixelRatio);
    // Setting a size also clears the layer.
    layer.width = width;
    layer.height = height;
    if (choosing && this.selected !== null) this.outline(this.selected, 0.9, false);
    const hovered = this.pointedAt ?? (choosing && this.pointer ? this.pick(this.pointer)[0] : undefined);
    if (hovered !== undefined) this.outline(hovered, 1, true);
  }

  outline(path, opacity, labelled) {
    const outline = game.scene && outlineEntity(game.store, game.scene, path, this.camera);
    if (!outline) return;
    const context = this.layer.getContext('2d');
    const bounds = this.canvas.getBoundingClientRect();
    const toX = (x) => bounds.left + x * bounds.width;
    const toY = (y) => bounds.top + y * bounds.height;
    context.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
    context.globalAlpha = opacity;
    context.lineCap = 'round';
    context.beginPath();
    for (const [x0, y0, x1, y1] of outline.lines) {
      context.moveTo(toX(x0), toY(y0));
      context.lineTo(toX(x1), toY(y1));
    }
    // The dark edge keeps the line visible on a picture of its own color.
    for (const [style, lineWidth] of [['rgb(0 0 0 / 0.55)', 4], [OUTLINE_COLOR, 2]]) {
      context.strokeStyle = style;
      context.lineWidth = lineWidth;
      context.stroke();
    }
    if (!labelled) return;
    const roof = Math.min(...outline.lines.flatMap(([, y0, , y1]) => [y0, y1]));
    this.label(context, path, toX(outline.center[0]), toY(outline.center[1]), toY(roof), bounds);
  }

  /** Names the entity above its outline, or at the edge of the picture that it lies beyond, with an arrow towards it. */
  label(context, path, x, y, roof, { left, top, right, bottom }) {
    const entity = game.scene.byPath.get(path);
    const name = [...game.scene.byName].find(([, named]) => named === entity)?.[0] ?? path;
    const outside = x < left || x > right || y < top || y > bottom;
    const arrow = outside ? 14 : 0;
    context.font = '600 12px system-ui, sans-serif';
    const halfWidth = context.measureText(name).width / 2 + 8;
    const halfHeight = 11;
    const clamp = (value, low, high) => Math.min(Math.max(value, low), Math.max(low, high));
    const cx = clamp(x, left + halfWidth + arrow + 4, right - halfWidth - arrow - 4);
    const cy = clamp(outside ? y : roof - halfHeight - 4, top + halfHeight + arrow + 4, bottom - halfHeight - arrow - 4);
    context.fillStyle = OUTLINE_COLOR;
    context.beginPath();
    context.roundRect(cx - halfWidth, cy - halfHeight, halfWidth * 2, halfHeight * 2, 6);
    if (outside) {
      const angle = Math.atan2(y - cy, x - cx);
      const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
      const reach = Math.min(halfWidth / Math.max(Math.abs(dx), 1e-6), halfHeight / Math.max(Math.abs(dy), 1e-6));
      const [bx, by] = [cx + dx * reach, cy + dy * reach];
      context.moveTo(bx + dx * 11, by + dy * 11);
      context.lineTo(bx - dy * 6, by + dx * 6);
      context.lineTo(bx + dy * 6, by - dx * 6);
      context.closePath();
    }
    context.fill();
    context.fillStyle = '#082f49';
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    context.fillText(name, cx, cy);
  }
}

function postProgress() {
  postToStudio({
    type: 'periberri:preview-progress',
    tick: game.loop.totalTicks,
    has3dView: getLastSurfaceDraw() !== null,
    showsEntities: game.scene !== null && (getLastSurfaceDraw() !== null || hasSpriteRects()),
    world: snapshotWorld(game.store),
  });
}

${pakError ? `console.error(${JSON.stringify(pakError)});\n` : ''}const appRoot = document.getElementById('app') || document.body;
let overview;
const isGameApp =
  game && typeof game.run === 'function' && typeof game.stepFrame === 'function' && game.loop;

if (!isGameApp) {
  showFailure(ENTRY + ' must export default defineGame({ ... }) from @periberri/core.');
} else {
  const canvas = document.createElement('canvas');
  const gameScreen = document.createElement('div');
  gameScreen.className = 'periberri-screen';
  ${orientation === 'any' ? '' : `gameScreen.innerHTML = ${JSON.stringify(ROTATE_PICTURE)};
  lockOrientationInFullscreen(gameScreen, ${JSON.stringify(orientation)});`}
  gameScreen.prepend(canvas);
  appRoot.replaceChildren(gameScreen);

  ${locales}
  ${loadScenesStatement(scenes)}
  ${minify ? components.apply : ''}
  ${theme.apply}
  ${pakKey.apply}
  let postedProcedures = [];
  const postVocabulary = () => {
    postedProcedures = game.procedures.names();
    postToStudio({ type: 'periberri:preview-vocabulary', vocabulary: describeVocabulary(), procedures: postedProcedures });
  };
  postVocabulary();

  ${minify ? "" : "enableInspection();"}
  const entityPicker = new EntityPicker(canvas, gameScreen);
  overview = new Overview(canvas, entityPicker);
  const picker = new ElementPicker(canvas, gameScreen);
  const { stepFrame } = game;
  /** Whether Studio has the preview on the screen. Behind another tab the game stands still and draws nothing. */
  let shown = true;
  game.stepFrame = (...args) => {
    if (!shown) return { ticks: 0, alpha: game.loop.alpha };
    const result = stepFrame(...args);
    overview.draw();
    postInspected();
    picker.refresh();
    entityPicker.draw();
    return result;
  };

  createWebHal(canvas, {
    fullscreenElement: gameScreen,
    // Studio sets the base for each preview. Built pages keep their files in \`assets/\`.
    assetBaseUrl: globalThis.__PERIBERRI_ASSET_BASE__ ?? './assets/',
    pakParts: globalThis.__PERIBERRI_PAK_PARTS__,
    // The previews of all projects have one origin, whose databases they share.
    saveDbName: ${JSON.stringify(`periberri-saves:${projectId}`)},
  })
    .then((hal) => {
      let lastMark = performance.now();
      let lastFrameCount = game.frameCount;

      const postStats = () => {
        const now = performance.now();
        const fps = Math.round(((game.frameCount - lastFrameCount) * 1000) / (now - lastMark));
        lastFrameCount = game.frameCount;
        lastMark = now;
        postToStudio({ type: 'periberri:preview-stats', fps });
        postProgress();
        postUi();
        // A game can register more while it runs.
        if (game.procedures.names().length !== postedProcedures.length) postVocabulary();
      };

      window.addEventListener('message', (ev) => {
        const data = ev.data;
        if (!data || typeof data !== 'object' || data.type !== 'periberri:studio-control') return;
        if (typeof data.shown === 'boolean') shown = data.shown;
        if (data.inspect !== undefined) {
          inspected = data.inspect;
          entityPicker.selected = data.inspect;
          inspectedAt = 0;
        }
        if (typeof data.isPlaying === 'boolean') {
          game.paused = !data.isPlaying;
          globalThis.__PERIBERRI_SET_AUDIO_PAUSED__(game.paused);
          if (game.paused) document.exitPointerLock?.();
          else overview.set(false);
        }
        if (typeof data.locale === 'string') game.requestLocale(data.locale);
        if (typeof data.overview === 'boolean' && game.paused) overview.set(data.overview);
        ${minify ? '' : 'if (data.uiLayers !== undefined) void replaceUiLayers(data.uiLayers);'}
        if (typeof data.sceneJson === 'string') editScene(data.sceneJson);
        if (typeof data.themeJson === 'string') setTheme(data.themeJson);
        if (data.picking !== undefined) {
          picker.on = data.picking === 'element';
          entityPicker.on = data.picking === 'entity';
        }
        if (data.pointedAt !== undefined) entityPicker.pointedAt = data.pointedAt;
        if (data.element !== undefined) picker.selectId(data.element);
        if (data.stepSingleFrame && game.paused) {
          game.stepFrame(game.loop.fixedDt, hal);
          postProgress();
        }
      });

      ${fonts.start}
      setInterval(postStats, STATS_INTERVAL_MS);
      postToStudio({ type: 'periberri:preview-ready', entryScript: ENTRY });
    })
    .catch((err) => {
      showFailure(ENTRY + ' could not start: ' + (err instanceof Error ? err.message : String(err)), err);
    });
}
`;

  const readFile = (file) => overlayByAbs.get(file) ?? readFileIfAny(file);
  const readText = (file) => readFile(file)?.toString();
  const settings = JSON.stringify([
    hashCode(CODE_FILES),
    [...new Set([buildRoot, repoRoot])].map((dir) => CONFIG_FILES.map((file) => readText(path.join(dir, file)))),
    resolvedProjectDir,
    buildRoot,
    minify,
  ]);
  // `import.meta.glob` and imports without an extension depend on which files there are.
  const fileList = JSON.stringify([...new Set([...listProjectFiles(resolvedProjectDir), ...overlayByRel.keys()])].sort());

  /**
   * Bundles `entry` into one script, or takes the script of the last build. `source` is the code of an entry that is not
   * a file. With `usesParts`, what it imports from the engine and the game stays outside, in the scripts that have it.
   */
  const bundlePart = ({ name, entry, source = null, usesParts = false, isWorker = false, isKept = true, check }) =>
    reuseBundle(
      {
        file: cacheDir !== null && isKept ? path.join(cacheDir, 'bundles', minify ? 'release' : 'preview', `${name}.json`) : null,
        key: createHash('sha256').update(JSON.stringify([settings, name === 'engine' ? '' : fileList, entry, source])).digest('hex'),
        readFile,
      },
      async (inputs) => {
        const { build, parseSync } = await importVite();
        check?.(parseSync);
        const engine = new Set();
        const plugin = {
          name: 'periberri-studio-part',
          // Before Vite's own handling of `?raw` and of workers, which reads the disk.
          enforce: 'pre',
          resolveId(specifier, importer) {
            if (specifier === entry) return entry;
            if (usesParts && ENGINE_SPECIFIER.test(specifier)) return `\0part:${specifier}`;
            if (specifier === GAME_PART_ID) return `\0${GAME_PART_ID}`;
            if (overlayByAbs.has(specifier)) return specifier;
            if (!importer || specifier.startsWith('\0')) return null;
            if (!specifier.startsWith('.') && !path.isAbsolute(specifier)) return null;
            const resolved = toModuleId(path.resolve(path.dirname(importer), specifier));
            if (resolved.endsWith(WORKER_QUERY)) return resolved;
            if (overlayByAbs.has(resolved)) return resolved;
            // Unsaved scenarios, and those of projects that exist only in the browser.
            if (resolved.endsWith('?raw') && overlayByAbs.has(resolved.slice(0, -4))) return resolved;
            return ['.ts', '.tsx', '.js', '.json'].map((ext) => resolved + ext).find((file) => overlayByAbs.has(file)) ?? null;
          },
          async load(id) {
            if (id === entry && source !== null) return source;
            if (id === `\0${GAME_PART_ID}`) return 'export default (await globalThis.__PERIBERRI_PARTS__.game.promise).default;';
            if (id.startsWith('\0part:')) {
              const specifier = id.slice('\0part:'.length);
              engine.add(specifier);
              const names = listModuleExports(resolveEngineModule(specifier), {
                parseSync,
                resolve: resolveEngineModule,
                readFile: (file) => {
                  inputs.note(file);
                  return readText(file);
                },
              });
              return `const part = (await globalThis.__PERIBERRI_PARTS__.engine.promise)[${JSON.stringify(specifier)}];
${names.map((name, i) => `const _${i} = part[${JSON.stringify(name)}];`).join('\n')}
export { ${names.map((name, i) => `_${i} as ${name}`).join(', ')} };`;
            }
            if (id.endsWith(WORKER_QUERY)) {
              const file = id.slice(0, -WORKER_QUERY.length);
              const name = `worker-${createHash('sha256').update(file).digest('hex').slice(0, 16)}`;
              const worker = await bundlePart({ name, entry: file, isWorker: true });
              inputs.include(worker.inputs);
              return inlineWorkerSource(worker.result.code);
            }
            if (id.startsWith('\0')) return null;
            // A style brings files that only Vite's own plugins know of.
            if (STYLE_FILE.test(id)) inputs.isComplete = false;
            const file = id.split('?')[0];
            inputs.note(file);
            if (!overlayByAbs.has(file)) return null;
            if (id.endsWith('?raw')) return `export default ${JSON.stringify(overlayByAbs.get(file))};`;
            return id === file ? overlayByAbs.get(file) : null;
          },
        };
        const result = await build({
          root: buildRoot,
          configFile: false,
          logLevel: 'silent',
          plugins: [plugin],
          oxc: {
            jsx: {
              runtime: 'automatic',
              importSource: '@periberri/gui',
              // Keeps where each element is written, so that Studio can open it.
              development: !minify,
            },
          },
          // Aliases apply before `resolveId`, which would then not see the engine's names.
          resolve: { alias: usesParts ? [TRACE_MAPPING_ALIAS] : [TRACE_MAPPING_ALIAS, ...ENGINE_ALIASES] },
          build: {
            write: false,
            minify,
            // Kept out of the script's text. The page carries the map in an element of its own.
            sourcemap: 'hidden',
            target: 'es2022',
            // An ES module, because `yoga-layout` loads its WebAssembly with a top-level await.
            ...(isWorker
              ? // Vite leaves the whitespace in a minified library.
                { modulePreload: false, rollupOptions: { input: entry, output: { format: 'es', codeSplitting: false } } }
              : { lib: { entry, formats: ['es'], fileName: () => `${name}.js` }, rollupOptions: { output: { codeSplitting: false } } }),
          },
        });
        const output = [result].flat().flatMap((built) => built.output);
        const chunk = output.find(({ type, isEntry }) => type === 'chunk' && isEntry);
        return {
          code: chunk.code,
          map: projectRelativeSourceMap(chunk.map, buildRoot, resolvedProjectDir),
          css: output.filter(({ type, fileName }) => type === 'asset' && fileName.endsWith('.css')).map((asset) => String(asset.source)).join('\n'),
          engine: [...engine],
        };
      },
    );

  const virtualEntry = (name) => toModuleId(path.join(buildRoot, `__periberri_${name}__.ts`));
  const check = (parseSync) => {
    for (const file of new Set([absEntryPath, ...usedComponents.map((component) => absPathOf(component.path))])) {
      checkGameGlobals(file, resolvedProjectDir, parseSync, readText, cacheDir);
    }
  };

  // What the layers import, by the name that `bundleUiLayers` gives it, for those that are edited while the game runs.
  const sharedIds = [
    ...new Set(
      usedComponents
        .filter(({ path: rel }) => rel.endsWith(UI_LAYER_FILE_SUFFIX))
        .flatMap(({ path: rel }) => listGameImports(rel, readText(absPathOf(rel)))),
    ),
  ];
  const isProjectFile = (id) => fs.existsSync(path.resolve(resolvedProjectDir, id.split('?')[0])) || overlayByRel.has(id);
  const shared = {
    imports: sharedIds.map((id, i) => `import * as shared${i} from ${JSON.stringify(isProjectFile(id) ? absPathOf(id) : id)};\n`).join(''),
    apply: `globalThis.__PERIBERRI_PARTS__.modules = { ${sharedIds.map((id, i) => `${JSON.stringify(id)}: shared${i}`).join(', ')} };\nglobalThis.__PERIBERRI_PARTS__.layers = ${JSON.stringify(usedComponents.map(({ name }) => name))};`,
  };

  let parts;
  if (minify) {
    // One script, so that what the game does not use of the engine is left out. A key in it is not kept in the cache.
    const page = await bundlePart({ name: 'page', entry: virtualEntry('boot'), source: bootSource, isKept: pakKey.apply === '', check });
    parts = { page: page.result };
  } else {
    const [game, boot] = await Promise.all([
      bundlePart({
        name: 'game',
        entry: virtualEntry('game'),
        // The components share their modules with the game, so they are in its script.
        source: `${components.imports}${shared.imports}import * as game from ${JSON.stringify(absEntryPath)};\n${components.apply}\n${shared.apply}\nglobalThis.__PERIBERRI_PARTS__.game.resolve(game);`,
        usesParts: true,
        check,
      }),
      bundlePart({ name: 'boot', entry: virtualEntry('boot'), source: bootSource, usesParts: true }),
    ]);
    const specifiers = [...new Set([...game.result.engine, ...boot.result.engine])].sort();
    const engine = await bundlePart({
      name: 'engine',
      entry: virtualEntry('engine'),
      source: `${specifiers.map((specifier, i) => `import * as m${i} from ${JSON.stringify(specifier)};`).join('\n')}
globalThis.__PERIBERRI_PARTS__.engine.resolve({ ${specifiers.map((specifier, i) => `${JSON.stringify(specifier)}: m${i}`).join(', ')} });`,
    });
    parts = Object.fromEntries(PREVIEW_PARTS.map((name) => [name, { engine, game, boot }[name].result]));
  }

  const scripts = Object.entries(parts)
    .map(
      ([name, { code, map }]) => `<script type="application/json" id="${sourceMapIdOf(name)}">${JSON.stringify(map).replaceAll('<', '\\u003c')}</script>
    <script type="module">${code.replace(/<\/script/gi, '<\\/script')}
//# sourceURL=${sourceUrlOf(name)}</script>`,
    )
    .join('\n    ');
  const escapedTitle = projectTitle
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  const html = `<!doctype html>
<html lang="ja">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapedTitle}</title>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Fredoka:wght@500;700&family=Zen+Maru+Gothic:wght@500;700&display=swap" />
    <style>
      html, body, #app {
        margin: 0;
        padding: 0;
        width: 100%;
        height: 100%;
        overflow: hidden;
      }
      ${gameScreenStyle(display)}
      ${Object.values(parts).map(({ css }) => css).join('\n')}
    </style>
  </head>
  <body>
    <div id="app"></div>
    <script>${AUDIO_PAUSE_SOURCE}</script>
    ${minify ? '' : '<script>globalThis.__PERIBERRI_PARTS__ = { engine: Promise.withResolvers(), game: Promise.withResolvers() };</script>'}
    ${scripts}
  </body>
</html>`;

  return {
    html,
    entryScript: manifestEntry,
    resolvedProjectDir,
  };
}

// CLI mode: read JSON request from stdin and write JSON response to stdout (used by Tauri Rust backend)
if (
  process.argv[1] &&
  fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  let rawStdin = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    rawStdin += chunk;
  }
  try {
    const req = rawStdin.trim() ? JSON.parse(rawStdin) : {};
    const res = await bundleProjectPreview(req);
    process.stdout.write(JSON.stringify({ ok: true, ...res }));
  } catch (err) {
    process.stdout.write(
      JSON.stringify({
        ok: false,
        error: err instanceof Error ? err.stack || err.message : String(err),
      }),
    );
    process.exitCode = 1;
  }
}

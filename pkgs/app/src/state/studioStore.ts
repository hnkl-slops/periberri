import {
  buildProject,
  checkProjectLayout,
  createSceneYaml,
  decodeProjectManifest,
  DEFAULT_SKETCH_FILE,
  defaultLocaleFile,
  isSandboxPath,
  localeFilesOf,
  localeOfPath,
  MANIFEST_FILE,
  setManifestYamlValue,
  setYamlValue,
  exportTranslationCsv,
  importTranslationCsv,
  parseFtl,
  serializeFtl,
  type BuildProjectOutput,
  type ExportCsvResult,
  type FtlEntry,
  type ImportCsvResult,
} from '@periberri/builder';
import { compilePbtalk, type ExtractedLine } from '@periberri/dialogue';
import {
  PeriBerriLanguageService,
  ensureLineIds,
  type EnsureLineIdsResult,
  type LspDiagnostic,
} from '@periberri/dialogue/lsp';
import type { AutoSaveStatus } from '../components/AutoSaveRing.tsx';
import { proxy, ref } from 'valtio';
import {
  atomicSaveProjectFile,
  type AtomicSaveResult,
  buildProjectOnDisk,
  type ProjectBuildResult,
  getWorkspaceInfo,
  isTauriEnvironment,
  materializeProjectOnDisk,
  projectStorageAt,
  persistLevelSnapshot,
  readProjectDirectoryOnDisk,
  readProjectDisk,
  runPerryDoctor,
  syncNativeWindowTheme,
} from '../bridge/tauriBridge.ts';
import { listBrowserProjects } from '../bridge/browserStorage.ts';
import { EXAMPLE_FOLDERS, readBundledExample } from '../data/exampleProjects.ts';
import { createProjectFromTemplate } from '../data/projectTemplates.ts';
import {
  buildProjectFromEntries,
  createEmptySketch,
  decodeManifestText,
  sceneFingerprint,
  serializeScene,
  type OpenedProject,
  type ProjectEntry,
  type SceneFileDiagnostic,
} from '../data/studioProject.ts';
import { isRecord } from '../data/isRecord.ts';
import { getProjectMetadata } from '../feats/symbol-indexing/projectMetadata.ts';
import type {
  ConsoleLogEntry,
  DoctorReport,
  LevelSnapshotEntry,
  ProjectTemplateId,
  LevelSketchDocument,
  RuntimeComponentMeta,
  SketchBuilding,
  SketchRoad,
  SpatialMemo,
  StudioMode,
  TargetPlatformId,
  TerrainControlPoint,
  ProjectTextFile,
} from '../types/project.ts';
import type { NameTargets } from '../feats/symbol-indexing/nameTargets.ts';
import { createDiskRecord, queueDiskTask } from './projectDiskRecord.ts';
import type { TestFileResult } from './projectTests.ts';
import { translateStatic } from '../locales/index.ts';

export interface PakSizeSegment {
  id: 'dialogue' | 'locale';
  bytes: number;
  colorClass: string;
}

export type StudioTheme = 'light' | 'dark';

/** Languages the screens of Studio are written in. */
export type StudioLanguage = 'en' | 'ja';

const THEME_STORAGE_KEY = 'periberri.studio.theme';
const LANGUAGE_STORAGE_KEY = 'periberri.studio.language';

function loadInitialTheme(): StudioTheme {
  if (typeof window === 'undefined') return 'light';
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'light' || saved === 'dark') return saved;
  } catch {
    // Ignore storage restriction in private/sandboxed webviews
  }
  return 'light';
}

/** The language the user chose before, or else the one the system is set to. */
function loadInitialLanguage(): StudioLanguage {
  if (typeof window === 'undefined') return 'en';
  try {
    const saved = window.localStorage.getItem(LANGUAGE_STORAGE_KEY);
    if (saved === 'en' || saved === 'ja') return saved;
  } catch {
    // Ignore storage restriction in private/sandboxed webviews
  }
  return window.navigator.language.startsWith('ja') ? 'ja' : 'en';
}

/** A project folder opened or created on disk since Studio started. */
export interface SessionProject {
  name: string;
  rootPath: string;
}

/** Plain copy of the running game's `app.store` that the preview page posts for the World State panel. */
export interface PreviewWorldSnapshot {
  readonly tick: number;
  readonly entityCount: number;
  readonly resources: readonly {
    readonly name: string;
    readonly changedTick: number;
    readonly values: Readonly<Record<string, unknown>>;
  }[];
  readonly tables: readonly {
    readonly name: string;
    readonly count: number;
    readonly changedTick: number;
    /** The first few rows only. */
    readonly rows: readonly { readonly entity: number; readonly values: Readonly<Record<string, unknown>> }[];
  }[];
}

export type LiveRows = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

export interface PreviewEntity {
  /** The id of the entity in the Scene Tree. */
  readonly path: string;
  /** Its rows by component or behavior, or `null` when the entity is not in the world now. */
  readonly rows: LiveRows | null;
}

export interface ThemeValue {
  /** Where it is in `ui/theme.yaml`, such as `tokens.accentColor`. */
  readonly path: string;
  readonly value: unknown;
  /** The endings of the files it may name, when it is the path of a file. */
  readonly formats?: readonly string[];
}

/** What the running game uses of what Studio can change about a GUI. */
export interface PreviewUi {
  readonly presets: readonly string[];
  readonly theme: readonly ThemeValue[];
  /** The UI layers the game has, with the props a scene can give them. */
  readonly layers: readonly {
    readonly id: string;
    readonly fields: readonly {
      readonly name: string;
      readonly value: number | boolean | string;
      readonly min?: number;
      readonly max?: number;
    }[];
  }[];
}

export const NO_PREVIEW_UI: PreviewUi = { presets: [], theme: [], layers: [] };

/** An element that the running game was made of in its last frame, with its place in the code of the project. */
export interface PreviewElement {
  readonly name: string;
  readonly file: string;
  /** `line:column` of its tag. */
  readonly at: string;
  readonly id: string | null;
  readonly children: readonly PreviewElement[];
}

/** An element of the running game's GUI that was clicked in the preview. */
export interface PickedElement {
  /** The `id` it has in the code, or `null` when it has none. */
  readonly id: string | null;
  readonly type: string;
  readonly text: string;
  readonly interactive: boolean;
  readonly style: Readonly<Record<string, unknown>>;
  readonly ancestors: readonly string[];
  /** Where the project's code makes it. */
  readonly location: { readonly file: string; readonly line: number; readonly column: number } | null;
  /** The part of a `.ui.tsx` file that makes it, or `null` for one that other code makes. */
  readonly part: { readonly layer: string; readonly path: readonly number[] } | null;
}

/** What is stacked over the editor: a file and where its cursor starts, or what a name in a script may stand for. */
export type EditorLayerContent =
  | { kind: 'file'; path: string; line: number; column: number }
  | { kind: 'name'; name: string; targets: NameTargets };

export type EditorLayer = EditorLayerContent & { id: number };

/** A file with unsaved edits that another program changed or deleted on disk. Its edits wait for the user's choice. */
export interface ExternalConflict {
  readonly path: string;
  readonly kind: 'changed' | 'deleted';
}

export interface StudioState {
  theme: StudioTheme;
  language: StudioLanguage;
  showLauncher: boolean;
  activeMode: StudioMode;
  projectsRoot: string;
  examplesRoot: string | null;
  /** `false` until a project is opened or created; `project` is an empty placeholder until then. */
  projectOpen: boolean;
  project: OpenedProject;
  openError: string | null;
  sessionProjects: SessionProject[];
  /** Projects made in the browser and kept in its private file system. Empty in the desktop app. */
  browserProjects: SessionProject[];
  dirtyFiles: string[];
  /** Saving leaves these files alone until the user has chosen. */
  externalConflicts: ExternalConflict[];
  /** Whether Studio asks what to do with `externalConflicts`. */
  askingAboutConflicts: boolean;
  autoSaveStatus: AutoSaveStatus;
  autoSaveProgress: number;
  lastSavedAt: string;
  hasRecoverySnapshot: boolean;
  /**
   * Set while Studio asks whether to save before the open project is left. `leaving` says whether another project
   * replaces it or the Studio window closes. `memoryOnly` is true when saving cannot reach the disk, as in the
   * browser, so the question is only whether to discard.
   */
  leavePrompt: {
    leaving: 'project' | 'studio';
    projectName: string;
    files: readonly string[];
    memoryOnly: boolean;
  } | null;
  /** What ⌘Z and ⇧⌘Z would undo and redo in the open scene. `null` when there is nothing. */
  sceneHistory: { undo: string | null; redo: string | null };

  // Selection & Editor state
  /** Rows selected in the scene tree, never empty. The last one is the one that was selected last. */
  selectedTreeIds: string[];
  /** The file whose tab is in front in the Scripts tab. Change it with `showScriptFile`. */
  activeScriptPath: string;
  /** The files with a tab in the Scripts tab, from left to right. */
  openScriptPaths: string[];
  /** What is stacked over the right of the editor by going to a definition, from bottom to top. */
  editorLayers: EditorLayer[];
  /** The text file that is open over the Inspector in the Scene tab. */
  previewedFile: string | null;
  editorCursorLine: number;
  playFromLineRequest: { line: number; nonce: number } | null;
  /** Whether the preview shows the dialogue as text instead of running the game. */
  previewShowsDialogue: boolean;
  /** Where the script editor should put the cursor once it shows `path`. Cleared when done. */
  editorJumpRequest: { path: string; line: number; column: number } | null;

  // Playback / Preview
  isPlaying: boolean;
  /** The running game's `app.loop.totalTicks`. */
  previewTick: number;
  /** Frame rate measured by the preview page; `null` until it reports one. */
  previewFps: number | null;
  /** `null` until the preview page posts the game's store. */
  previewWorld: PreviewWorldSnapshot | null;
  /** What the running game holds about the selected entity, or `null` before it has told. */
  previewEntity: PreviewEntity | null;
  previewUi: PreviewUi;
  /** The elements of the GUIs on the screen, or `null` while no game tells them. */
  previewElements: readonly PreviewElement[] | null;
  /** The text of each `.ui.tsx` file that the running game shows, by path. */
  previewUiLayers: Readonly<Record<string, string>>;
  /** What a click in the preview chooses instead of going to the game: an element of the GUI, or an entity. */
  picking: 'element' | 'entity' | null;
  /** The row under the mouse in the Scene Tree, which the preview outlines. */
  hoveredTreeId: string | null;
  pickedElement: PickedElement | null;
  /** The `id` of an element the preview is asked to choose. */
  elementToFind: string | null;
  /** What the running game's scenes may be made of. Empty until the preview page reports it. */
  runtimeVocabulary: readonly RuntimeComponentMeta[];
  /** The procedures that the running game has registered, or `null` before its preview has started. */
  runtimeProcedures: readonly string[] | null;
  stepFrameNonce: number;
  hotReloadNonce: number;
  activePreviewLocale: string;

  // Diagnostics & Build (non-proxied heavy binary objects via ref())
  doctorReport: DoctorReport | null;
  buildOutput: BuildProjectOutput | null;
  buildBreakdown: PakSizeSegment[];
  lastBuiltAt: string | null;
  lspDiagnostics: Record<string, LspDiagnostic[]>;

  // Console logs
  logs: ConsoleLogEntry[];
  /** The id of the entry the Console is asked to show. Cleared when done. */
  logToShow: string | null;

  // Tests of the project
  /** By the path of the test file. A file that was not run, or was edited since, is not in it. */
  testResults: Record<string, TestFileResult>;
  /** The test files that are running, or `null` when none are. */
  runningTests: readonly string[] | null;

  // Wrapped with valtio ref() so its internal Maps stay untouched
  lspService: PeriBerriLanguageService;
}

function createSyncedLsp(project: OpenedProject): PeriBerriLanguageService {
  const lsp = new PeriBerriLanguageService({});
  for (const file of Object.values(project.files)) {
    if (file.kind === 'pbtalk') {
      lsp.openDocument(file.path, file.content, 1);
    }
  }
  return lsp;
}

export function computeDiagnosticsMap(
  project: OpenedProject,
  lsp: PeriBerriLanguageService,
): Record<string, LspDiagnostic[]> {
  const map: Record<string, LspDiagnostic[]> = {};
  for (const file of Object.values(project.files)) {
    if (file.kind === 'pbtalk') {
      map[file.path] = lsp.getDiagnostics(file.path);
    }
  }
  return map;
}

/** Sizes of the parts Studio can pack: compiled dialogue and locale archives. */
function computePakBreakdown(
  project: OpenedProject,
  buildOut: BuildProjectOutput,
): PakSizeSegment[] {
  const dialogueBytes = Object.values(project.files)
    .filter((f) => f.kind === 'pbtalk')
    .reduce((sum, f) => sum + compilePbtalk(f.content, { file: f.path }).bytecode.byteLength, 0);
  const localeBytes = Object.values(buildOut.localePaks).reduce(
    (sum, pak) => sum + pak.byteLength,
    0,
  );

  const segments: PakSizeSegment[] = [
    { id: 'dialogue', bytes: dialogueBytes, colorClass: 'bg-sky-500' },
    { id: 'locale', bytes: localeBytes, colorClass: 'bg-emerald-500' },
  ];
  return segments.filter((s) => s.bytes > 0);
}

function nowStamp(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 8);
}

let logSeq = 1;
let editorLayerSeq = 1;

export function createStudioStore(): StudioState {
  const placeholder: OpenedProject = {
    id: '',
    rootPath: '',
    manifest: decodeProjectManifest({}),
    files: {},
    scene: null,
    sceneDiagnostics: [],
    levelSketch: null,
    onDisk: false,
    disk: createDiskRecord([]),
  };

  return proxy<StudioState>({
    theme: loadInitialTheme(),
    language: loadInitialLanguage(),
    showLauncher: false,
    activeMode: 'workspace',
    projectsRoot: '.periberri-studio/projects',
    examplesRoot: 'examples',
    projectOpen: false,
    project: placeholder,
    openError: null,
    sessionProjects: [],
    browserProjects: [],
    dirtyFiles: [],
    externalConflicts: [],
    askingAboutConflicts: false,
    autoSaveStatus: 'saved',
    autoSaveProgress: 1,
    lastSavedAt: nowStamp(),
    hasRecoverySnapshot: false,
    leavePrompt: null,
    sceneHistory: { undo: null, redo: null },

    selectedTreeIds: ['scene-root'],
    activeScriptPath: '',
    openScriptPaths: [],
    editorLayers: [],
    previewedFile: null,
    editorCursorLine: 1,
    playFromLineRequest: null,
    previewShowsDialogue: false,
    editorJumpRequest: null,

    isPlaying: true,
    previewTick: 0,
    previewFps: null,
    previewWorld: null,
    previewEntity: null,
    previewUi: NO_PREVIEW_UI,
    previewElements: null,
    previewUiLayers: {},
    picking: null,
    hoveredTreeId: null,
    pickedElement: null,
    elementToFind: null,
    runtimeVocabulary: [],
    runtimeProcedures: null,
    stepFrameNonce: 0,
    hotReloadNonce: 0,
    activePreviewLocale: '',

    doctorReport: null,
    buildOutput: null,
    buildBreakdown: [],
    lastBuiltAt: null,
    lspDiagnostics: {},

    logs: [],
    logToShow: null,
    testResults: {},
    runningTests: null,

    lspService: ref(createSyncedLsp(placeholder)),
  });
}

export const studioStore: StudioState = createStudioStore();

void hydrateStudioDiskWorkspace(studioStore);

// ── Studio Actions (purely operating on a StudioState so tests can use isolated instances) ──

export function setStudioTheme(state: StudioState, theme: StudioTheme): void {
  state.theme = theme;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // Ignore storage failures
    }
  }
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = theme;
  }
  void syncNativeWindowTheme(theme);
}

export function setStudioLanguage(state: StudioState, language: StudioLanguage): void {
  state.language = language;
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {
    // Ignore storage failures
  }
}

/** Adds an entry to the Console and returns its id. */
export function appendLog(
  state: StudioState,
  source: ConsoleLogEntry['source'],
  level: ConsoleLogEntry['level'],
  message: string,
): string {
  const id = `log_${logSeq++}`;
  state.logs.unshift({
    id,
    timestamp: nowStamp(),
    source,
    level,
    message,
  });
  if (state.logs.length > 120) {
    state.logs.length = 120;
  }
  return id;
}

/** Puts `message` in place of the text of the entry `id`, unless the Console was cleared since. */
export function replaceLogMessage(state: StudioState, id: string, message: string): void {
  const entry = state.logs.find((log) => log.id === id);
  if (entry) entry.message = message;
}

export function markDirty(state: StudioState, filePath: string): void {
  if (!state.dirtyFiles.includes(filePath)) {
    state.dirtyFiles.push(filePath);
  }
  delete state.testResults[filePath];
  state.autoSaveStatus = 'dirty';
  state.autoSaveProgress = 0.65;
}

/** Drops `paths` from the unsaved files, as when undo brings a file back or the file is gone. */
export function clearDirty(state: StudioState, paths: readonly string[]): void {
  state.dirtyFiles = state.dirtyFiles.filter((path) => !paths.includes(path));
  if (state.dirtyFiles.length > 0) return;
  state.autoSaveStatus = 'saved';
  state.autoSaveProgress = 1;
}

export interface SaveResult {
  saved: number;
  failed: number;
  /** Files that stay unsaved because there is no disk access outside the desktop app. */
  memoryOnly: number;
  /** Files that stay unsaved because another program changed them. The user is asked about them. */
  conflicts: number;
}

/** Whether every edit the save was asked for is on disk now, where builds read the project. */
export function reachedDisk({ failed, conflicts }: SaveResult): boolean {
  return failed === 0 && conflicts === 0;
}

/** One-line description of a save attempt for toasts. */
export function describeSaveResult(res: SaveResult): string {
  if (res.failed > 0) return translateStatic('save.failed', { count: res.failed });
  if (res.conflicts > 0) return translateStatic('save.conflicts', { count: res.conflicts });
  if (res.memoryOnly > 0) return translateStatic('save.memoryOnly');
  return res.saved > 0 ? translateStatic('save.saved', { count: res.saved }) : translateStatic('save.nothing');
}

/** Notes that another program changed or deleted `path`, which has unsaved edits. */
export function addExternalConflict(state: StudioState, conflict: ExternalConflict): void {
  state.externalConflicts = [...state.externalConflicts.filter(({ path }) => path !== conflict.path), conflict];
}

/** Forgets the conflicts of `paths`, as when the user has chosen or the file is gone. */
export function dropExternalConflicts(state: StudioState, paths: readonly string[]): void {
  state.externalConflicts = state.externalConflicts.filter(({ path }) => !paths.includes(path));
  if (state.externalConflicts.length === 0) state.askingAboutConflicts = false;
}

/**
 * Writes one file of the open project where it is kept. A file that another program changed is left alone and becomes
 * a conflict. It runs inside a disk task.
 */
export async function writeProjectFile(state: StudioState, path: string, content: string): Promise<AtomicSaveResult> {
  const { rootPath, disk } = state.project;
  const res = await atomicSaveProjectFile(rootPath, path, content, disk.texts.get(path));
  if (res.ok && res.via !== 'memory-sandbox') disk.texts.set(path, content);
  if (res.conflict) addExternalConflict(state, { path, kind: res.conflict });
  return res;
}

/**
 * Writes unsaved files to disk and restarts the preview so it runs the latest edits. Files that another program
 * changed meanwhile are not written, and the user is asked about them.
 */
export function saveAllDirtyFiles(state: StudioState): Promise<SaveResult> {
  return queueDiskTask(state.project, () => writeDirtyFiles(state));
}

async function writeDirtyFiles(state: StudioState): Promise<SaveResult> {
  const result: SaveResult = { saved: 0, failed: 0, memoryOnly: 0, conflicts: 0 };
  if (state.dirtyFiles.length === 0) return result;

  state.autoSaveStatus = 'saving';
  state.autoSaveProgress = 0.35;

  const { project } = state;
  const contents = new Map(
    serializeProjectDiskFiles(project).map((f) => [f.path, f.content]),
  );
  const fingerprint = project.scene ? sceneFingerprint(project.scene.definition) : '';
  const unsaved: string[] = [];
  const saving = [...state.dirtyFiles];
  for (const path of saving) {
    const content = contents.get(path);
    if (content === undefined) continue;
    if (state.externalConflicts.some((conflict) => conflict.path === path)) {
      unsaved.push(path);
      result.conflicts += 1;
      continue;
    }
    const res = await writeProjectFile(state, path, content);
    if (res.ok && res.via !== 'memory-sandbox') {
      result.saved += 1;
      if (project.scene?.path === path) {
        project.scene.savedText = content;
        project.scene.savedFingerprint = fingerprint;
      }
      continue;
    }
    unsaved.push(path);
    if (res.ok) {
      result.memoryOnly += 1;
      continue;
    }
    if (res.conflict) {
      result.conflicts += 1;
      continue;
    }
    result.failed += 1;
    appendLog(state, 'Tauri', 'error', `Failed to save ${path}: ${res.error ?? 'unknown error'}`);
  }

  // Edits made while the files were written are not in them.
  const latest = new Map(serializeProjectDiskFiles(project).map((f) => [f.path, f.content]));
  const editedMeanwhile = saving.filter((path) => !unsaved.includes(path) && latest.has(path) && latest.get(path) !== contents.get(path));
  const addedMeanwhile = state.dirtyFiles.filter((path) => !saving.includes(path));
  state.dirtyFiles = [...unsaved, ...editedMeanwhile, ...addedMeanwhile];
  state.autoSaveStatus = state.dirtyFiles.length === 0 ? 'saved' : 'dirty';
  state.autoSaveProgress = state.dirtyFiles.length === 0 ? 1 : 0.65;
  if (result.conflicts > 0) state.askingAboutConflicts = true;
  state.hasRecoverySnapshot = result.failed > 0;
  state.hotReloadNonce += 1;

  if (result.saved > 0) {
    state.lastSavedAt = nowStamp();
    appendLog(state, 'Studio', 'success', `Saved ${result.saved} file(s) to ${project.rootPath}.`);
  }
  if (result.memoryOnly > 0) {
    appendLog(
      state,
      'Studio',
      'warning',
      `${result.memoryOnly} edited file(s) applied to the preview only. Files on disk are unchanged.`,
    );
  }
  return result;
}

export function updateTextFile(
  state: StudioState,
  path: string,
  content: string,
): void {
  // Editors that show the same file tell of each other's edits, and of text that was read again from disk.
  if (state.project.files[path]?.content === content) return;
  if (replaceFileText(state, path, content)) markDirty(state, path);
}

/** Puts `content` into a text file Studio holds, and updates what follows from it. Returns whether there is the file. */
export function replaceFileText(state: StudioState, path: string, content: string): boolean {
  const existing = state.project.files[path];
  if (!existing) return false;
  existing.content = content;

  if (existing.kind === 'pbtalk') {
    state.lspService.updateDocument(path, content);
    state.lspDiagnostics[path] = state.lspService.getDiagnostics(path);
  } else if (path === MANIFEST_FILE) {
    try {
      state.project.manifest = decodeManifestText(state.project.rootPath, content);
    } catch {
      // Keep the last valid manifest while the YAML is being typed
    }
  }
  return true;
}

/**
 * Sets one value inside `periberri.yaml` and re-reads the manifest from it.
 * Keys Studio doesn't know about are left as they are. `undefined` removes the value.
 */
export function setManifestValue(
  state: StudioState,
  path: readonly string[],
  value: string | boolean | readonly string[] | undefined,
): void {
  const file = state.project.files[MANIFEST_FILE];
  if (!file) return;
  let changed: string;
  try {
    changed = value === undefined ? setYamlValue(file.content, path, undefined) : setManifestYamlValue(file.content, path, value);
  } catch {
    appendLog(state, 'Studio', 'error', `${MANIFEST_FILE} has a syntax error. Fix it before changing settings.`);
    return;
  }
  updateTextFile(state, MANIFEST_FILE, changed);
}

/** Brings the tab of `path` to the front, adding it when there is none. The files stacked over the editor close. */
export function showScriptFile(state: StudioState, path: string): void {
  if (!state.openScriptPaths.includes(path)) state.openScriptPaths.push(path);
  state.activeScriptPath = path;
  state.editorLayers = [];
}

/** Closes the tab of `path`. Its unsaved edits stay in the project. The last tab stays open. */
export function closeScriptTab(state: StudioState, path: string): void {
  const index = state.openScriptPaths.indexOf(path);
  if (index < 0 || state.openScriptPaths.length === 1) return;
  state.openScriptPaths.splice(index, 1);
  if (state.activeScriptPath !== path) return;
  showScriptFile(state, state.openScriptPaths[Math.min(index, state.openScriptPaths.length - 1)]!);
}

/**
 * Stacks `content` over the editor it was reached from: the layer `fromLayerId`, or the editor of the tabs for `null`.
 * The layers that were above that editor close.
 */
export function openEditorLayer(
  state: StudioState,
  content: EditorLayerContent,
  fromLayerId: number | null,
): void {
  const below = state.editorLayers.findIndex((layer) => layer.id === fromLayerId) + 1;
  state.editorLayers = [...state.editorLayers.slice(0, below), { id: editorLayerSeq++, ...content }];
}

/** Closes every layer above the layer `id`, so that it is on top. */
export function closeEditorLayersAbove(state: StudioState, id: number): void {
  state.editorLayers = state.editorLayers.slice(0, state.editorLayers.findIndex((layer) => layer.id === id) + 1);
}

/** Opens `path` in the Scripts tab. With `at`, the cursor goes to that line and column. */
export function openFileInScriptEditor(
  state: StudioState,
  path: string,
  at?: { line: number; column: number },
): void {
  if (state.project.files[path]) {
    showScriptFile(state, path);
    if (at) state.editorJumpRequest = { path, ...at };
  }
  state.activeMode = 'script';
}

export function autoAssignPbtalkLineIds(
  state: StudioState,
  path: string,
  prefix = 'p01',
): EnsureLineIdsResult | null {
  const file = state.project.files[path];
  if (!file || file.kind !== 'pbtalk') return null;
  const result = ensureLineIds(file.content, prefix);
  if (result.addedIds.length > 0) {
    updateTextFile(state, path, result.text);
    appendLog(
      state,
      'LSP',
      'success',
      `Auto-assigned ${result.addedIds.length} stable #id tag(s) in ${path}.`,
    );
  } else {
    appendLog(state, 'LSP', 'info', `All utterances & choices in ${path} already have #id tags.`);
  }
  return result;
}

/** Every file of the project as it would be written to disk. */
export function serializeProjectDiskFiles(proj: OpenedProject): ProjectEntry[] {
  return [
    ...Object.values(proj.files).map(({ path, content }) => ({ path, content })),
    ...(proj.scene ? [{ path: proj.scene.path, content: serializeScene(proj.scene) }] : []),
    ...(proj.levelSketch
      ? [{ path: proj.levelSketch.path, content: createSceneYaml(proj.levelSketch) }]
      : []),
  ];
}

export async function hydrateStudioDiskWorkspace(
  state: StudioState,
): Promise<void> {
  const info = await getWorkspaceInfo();
  state.projectsRoot = info.projectsRoot;
  state.examplesRoot = info.examplesRoot;
  if (!info.tauriRuntime) await refreshBrowserProjects(state);
}

async function refreshBrowserProjects(state: StudioState): Promise<void> {
  const rootPaths = await listBrowserProjects(state.projectsRoot);
  state.browserProjects = rootPaths.map((rootPath) => ({ name: rootPath.split('/').pop()!, rootPath }));
}

/** Paths of the folders under `examples/` that Studio can open. */
export function listExamplePaths(examplesRoot: string | null): string[] {
  if (examplesRoot === null) return [];
  return EXAMPLE_FOLDERS.map((name) => `${examplesRoot.replace(/\/$/, '')}/${name}`);
}

async function readProjectEntries(rootPath: string): Promise<readonly ProjectEntry[]> {
  const entries =
    (await readProjectDirectoryOnDisk(rootPath)) ??
    // The bundled texts are as old as the page.
    (await readProjectDisk(rootPath))?.files ??
    (await readBundledExample(rootPath));
  if (entries) return entries;
  throw new Error(
    translateStatic('picker.needsDesktopApp'),
  );
}

function rememberProject(state: StudioState, proj: OpenedProject): void {
  if (!isTauriEnvironment()) return;
  state.sessionProjects = [
    { name: proj.manifest.name, rootPath: proj.rootPath },
    ...state.sessionProjects.filter((p) => p.rootPath !== proj.rootPath),
  ];
}

export type LeaveChoice = 'save' | 'discard' | 'cancel';

let answerLeavePrompt: ((choice: LeaveChoice) => void) | null = null;

/** Answers the question `leavePrompt` shows. */
export function resolveLeavePrompt(state: StudioState, choice: LeaveChoice): void {
  state.leavePrompt = null;
  const answer = answerLeavePrompt;
  answerLeavePrompt = null;
  answer?.(choice);
}

/**
 * Asks what to do with unsaved edits before the open project is left, and saves them when asked. Returns whether
 * the project may be left.
 */
export async function mayLeaveProject(state: StudioState, leaving: 'project' | 'studio'): Promise<boolean> {
  if (!state.projectOpen || state.dirtyFiles.length === 0) return true;
  const storage = await projectStorageAt(state.project.rootPath);
  // A question still on screen is answered as cancelled, so only the newest request goes on.
  resolveLeavePrompt(state, 'cancel');
  state.leavePrompt = {
    leaving,
    projectName: state.project.manifest.name,
    files: [...state.dirtyFiles],
    memoryOnly: storage === 'memory-sandbox',
  };
  const choice = await new Promise<LeaveChoice>((resolve) => {
    answerLeavePrompt = resolve;
  });
  if (choice === 'cancel') return false;
  if (choice === 'discard') return true;
  const saved = await saveAllDirtyFiles(state);
  return reachedDisk(saved) && saved.memoryOnly === 0;
}

/** Opens the folder at `rootPath`. On failure the current project stays open and `openError` is set. */
export async function openProjectFolder(
  state: StudioState,
  rootPath: string,
): Promise<boolean> {
  state.openError = null;
  if (!(await mayLeaveProject(state, 'project'))) return false;
  try {
    const entries = await readProjectEntries(rootPath);
    loadProjectIntoStore(state, buildProjectFromEntries(rootPath, entries, true));
  } catch (err) {
    state.openError = translateStatic('picker.couldNotOpenFolder', { path: rootPath, reason: err instanceof Error ? err.message : String(err) });
    appendLog(state, 'Studio', 'error', state.openError);
    return false;
  }
  rememberProject(state, state.project);
  appendLog(state, 'Studio', 'info', `Opened ${rootPath}`);
  return true;
}

/**
 * Makes a project in a new folder inside `parentFolder`, or inside the default one, and opens it. Returns why it was
 * not made, or `null` when it was made or the user chose to stay with the open project.
 */
export async function openNewProjectFromTemplate(
  state: StudioState,
  template: ProjectTemplateId,
  name: string,
  parentFolder?: string,
): Promise<string | null> {
  if (!(await mayLeaveProject(state, 'project'))) return null;
  const proj = createProjectFromTemplate(template, name, parentFolder?.trim() || state.projectsRoot);
  const files = serializeProjectDiskFiles(proj);
  const mat = await materializeProjectOnDisk(proj.rootPath, files);
  if (!mat.ok) {
    return mat.reason === 'folder-not-empty'
      ? translateStatic('picker.folderNotEmpty', { path: proj.rootPath })
      : translateStatic('picker.couldNotCreate', { path: proj.rootPath, reason: mat.error });
  }
  proj.onDisk = mat.via !== 'memory-sandbox';
  // The scene is written with the ids that its entities got when the template was opened.
  proj.disk = createDiskRecord(files);
  if (proj.scene) proj.scene.savedText = proj.disk.texts.get(proj.scene.path)!;
  loadProjectIntoStore(state, proj);
  if (mat.via === 'memory-sandbox') {
    appendLog(
      state,
      'Studio',
      'warning',
      `Created "${proj.manifest.name}" in memory. This browser has no private file system to keep it in.`,
    );
    return null;
  }
  if (mat.via === 'browser-storage') {
    await refreshBrowserProjects(state);
    appendLog(state, 'Studio', 'success', `Created "${proj.manifest.name}" in this browser's private file system.`);
    return null;
  }
  rememberProject(state, state.project);
  appendLog(state, 'Studio', 'success', `Created "${proj.manifest.name}" at ${mat.rootPath}.`);
  return null;
}

/** Saves the project and builds it into `dist/` on disk, as a build from the command line does. */
export async function writeProjectBuild(state: StudioState): Promise<ProjectBuildResult> {
  const saved = await saveAllDirtyFiles(state);
  if (!reachedDisk(saved)) return { ok: false, logs: [describeSaveResult(saved)] };
  const { rootPath, manifest } = state.project;
  const { enabled, keyHex } = manifest.encryption;
  const result = await buildProjectOnDisk(rootPath, enabled && keyHex ? keyHex : null);
  for (const line of result.logs) appendLog(state, 'Build', result.ok ? 'info' : 'error', line);
  return result;
}

export function logSceneDiagnostics(state: StudioState, diagnostics: readonly SceneFileDiagnostic[]): void {
  for (const d of diagnostics) {
    const where = d.path ? `${d.file} ${d.path}` : d.file;
    appendLog(state, 'Studio', d.severity === 'error' ? 'error' : 'warning', `${where}: ${d.message}`);
  }
}

export function loadProjectIntoStore(
  state: StudioState,
  proj: OpenedProject,
): void {
  const paths = Object.keys(proj.files);
  state.project = proj;
  state.projectOpen = true;
  state.showLauncher = false;
  state.openError = null;
  state.dirtyFiles = [];
  state.externalConflicts = [];
  state.askingAboutConflicts = false;
  state.autoSaveStatus = 'saved';
  state.autoSaveProgress = 1;
  state.sceneHistory = { undo: null, redo: null };
  state.selectedTreeIds = ['scene-root'];
  state.activeScriptPath =
    [proj.manifest.entryScript, paths.find((p) => p.endsWith('.pbtalk'))].find(
      (p) => p !== undefined && p in proj.files,
    ) ?? MANIFEST_FILE;
  state.openScriptPaths = [state.activeScriptPath];
  state.previewedFile = null;
  state.editorLayers = [];
  state.activePreviewLocale = proj.manifest.defaultLocale;
  state.previewShowsDialogue = false;
  state.previewTick = 0;
  state.previewFps = null;
  state.previewWorld = null;
  state.previewEntity = null;
  state.previewUi = NO_PREVIEW_UI;
  state.previewElements = null;
  state.picking = null;
  state.hoveredTreeId = null;
  state.pickedElement = null;
  state.runtimeVocabulary = [];
  state.runtimeProcedures = null;
  state.testResults = {};

  logSceneDiagnostics(state, proj.sceneDiagnostics);

  const lsp = createSyncedLsp(proj);
  state.lspService = ref(lsp);
  state.lspDiagnostics = computeDiagnosticsMap(proj, lsp);
  state.hotReloadNonce += 1;
  runProjectBuild(state);
}

export function createLevelSketchDocument(state: StudioState): LevelSketchDocument {
  state.project.levelSketch = createEmptySketch(DEFAULT_SKETCH_FILE);
  markDirty(state, state.project.levelSketch.path);
  return state.project.levelSketch;
}

// ── Translation CSV Export / Validated Import Workflows ──

export function extractProjectDialogueLines(state: StudioState): ExtractedLine[] {
  const lines: ExtractedLine[] = [];
  for (const file of Object.values(state.project.files)) {
    if (file.kind === 'pbtalk') {
      const compiled = compilePbtalk(file.content, {
        file: file.path,
        speakerAliases: { ...state.project.manifest.speakerAliases },
      });
      lines.push(...compiled.lines);
    }
  }
  return lines;
}

/** The translations of `locale` from all its files, by line id. */
export function readTranslations(
  files: Readonly<Record<string, Pick<ProjectTextFile, 'content'>>>,
  locale: string,
): Map<string, string> {
  return new Map(localeFilesOf(Object.keys(files), locale).flatMap((path) => [...parseFtl(files[path]!.content).map]));
}

/** Writes `translations` into the files that have each line, and those no file has into the default one. */
function writeTranslations(state: StudioState, locale: string, translations: ReadonlyMap<string, string>): string[] {
  const { files } = state.project;
  const paths = Object.keys(files);
  const missing = new Map(translations);
  const changed = new Set<string>();
  const save = (path: string, entries: readonly FtlEntry[]) => {
    const content = serializeFtl(entries);
    if (files[path]) files[path].content = content;
    else files[path] = { path, kind: 'ftl', content };
    markDirty(state, path);
    changed.add(path);
  };
  for (const path of localeFilesOf(paths, locale)) {
    const { entries } = parseFtl(files[path]!.content);
    const next = entries.map((entry) => ({ ...entry, value: translations.get(entry.id) ?? entry.value }));
    for (const { id } of entries) missing.delete(id);
    if (next.some(({ value }, index) => value !== entries[index]!.value)) save(path, next);
  }
  if (missing.size > 0) {
    const path = defaultLocaleFile(paths, locale);
    const added = Array.from(missing, ([id, value]) => ({ id, value }));
    save(path, [...parseFtl(files[path]?.content ?? '').entries, ...added]);
  }
  return [...changed];
}

export function exportProjectTranslationCsv(
  state: StudioState,
  locale: string,
  mode: 'all' | 'diff',
): ExportCsvResult {
  const lines = extractProjectDialogueLines(state);
  return exportTranslationCsv(lines, {
    mode,
    existingTarget: readTranslations(state.project.files, locale),
  });
}

export function validateAndImportTranslationCsv(
  state: StudioState,
  locale: string,
  csvText: string,
  options: { applyToFtl: boolean; maxLength?: number; rejectErrorRows?: boolean },
): ImportCsvResult {
  const lines = extractProjectDialogueLines(state);
  const existingTarget = readTranslations(state.project.files, locale);

  const result = importTranslationCsv(csvText, {
    sourceLines: lines,
    existingTarget,
    maxLength: options.maxLength,
    rejectErrorRows: options.rejectErrorRows ?? true,
  });

  if (options.applyToFtl) {
    const written = writeTranslations(state, locale, result.merged);
    runProjectBuild(state);
    appendLog(
      state,
      'Studio',
      result.hasErrors ? 'warning' : 'success',
      `Imported CSV into ${written.join(', ') || locale}: ${result.updatedCount} updated, ${result.preservedCount} preserved, ${result.issues.length} issue(s).`,
    );
  }

  return result;
}

// ── Level Sketch Snapshot History ──

export async function createLevelSketchSnapshot(
  state: StudioState,
  label?: string,
): Promise<LevelSnapshotEntry> {
  const sk = state.project.levelSketch ?? createLevelSketchDocument(state);
  const snap: LevelSnapshotEntry = {
    id: `snap_${Date.now().toString(36)}`,
    label: label?.trim() || translateStatic('sketch.numberedSnapshot', { number: sk.snapshots.length + 1 }),
    timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
    summary: translateStatic('sketch.summary', {
      terrain: sk.terrainPoints.length,
      buildings: sk.buildings.length,
      roads: sk.roads.length,
      memos: sk.memos.length,
    }),
    data: {
      terrainPoints: sk.terrainPoints.map((p): TerrainControlPoint => ({ ...p })),
      buildings: sk.buildings.map((b): SketchBuilding => ({ ...b })),
      roads: sk.roads.map((r): SketchRoad => ({
        ...r,
        p0: { ...r.p0 },
        p1: { ...r.p1 },
        p2: { ...r.p2 },
      })),
      memos: sk.memos.map((m): SpatialMemo => ({ ...m })),
    },
  };
  sk.snapshots.unshift(snap);
  markDirty(state, sk.path);
  const { persistedVia } = await persistLevelSnapshot(state.project.rootPath, sk.name, snap);
  appendLog(
    state,
    'Studio',
    persistedVia === 'memory-sandbox' ? 'warning' : 'success',
    persistedVia === 'memory-sandbox'
      ? `Snapshot "${snap.label}" is kept in memory only.`
      : `Saved level sketch snapshot "${snap.label}" (${snap.summary}).`,
  );
  return snap;
}

export function restoreLevelSketchSnapshot(
  state: StudioState,
  snapshotId: string,
): boolean {
  const sk = state.project.levelSketch;
  const snap = sk?.snapshots.find((s) => s.id === snapshotId);
  if (!sk || !snap) return false;
  sk.terrainPoints = snap.data.terrainPoints.map((p) => ({ ...p }));
  sk.buildings = snap.data.buildings.map((b) => ({ ...b }));
  sk.roads = snap.data.roads.map((r) => ({
    ...r,
    p0: { ...r.p0 },
    p1: { ...r.p1 },
    p2: { ...r.p2 },
  }));
  sk.memos = snap.data.memos.map((m) => ({ ...m }));
  markDirty(state, sk.path);
  appendLog(state, 'Studio', 'info', `Restored level sketch snapshot "${snap.label}".`);
  return true;
}

// ── Live @periberri/builder Pipeline ──

export function runProjectBuild(state: StudioState): BuildProjectOutput {
  const { manifest, files } = state.project;
  const pbtalkFiles = Object.values(files)
    .filter((f) => f.kind === 'pbtalk' && !isSandboxPath(f.path))
    .map((f) => ({ path: f.path, source: f.content }));

  const localeFiles = Object.values(files).flatMap(({ path, content }) => {
    const locale = localeOfPath(path);
    return locale !== null && manifest.locales.includes(locale) ? [{ path, locale, source: content }] : [];
  });

  const packed = buildProject({
    manifest: {
      name: manifest.name,
      defaultLocale: manifest.defaultLocale,
      locales: manifest.locales,
      entryScene: manifest.entryScene,
      entryScript: manifest.entryScript,
      release: true,
      encryptionKey:
        manifest.encryption.enabled && manifest.encryption.keyHex
          ? manifest.encryption.keyHex
          : undefined,
      speakerAliases: { ...manifest.speakerAliases },
    },
    pbtalkFiles,
    localeFiles,
    textTags: getProjectMetadata(state).textTags,
  });

  const diagnostics = [...checkProjectLayout(serializeProjectDiskFiles(state.project), manifest), ...packed.diagnostics];
  const out = { ...packed, diagnostics, ok: !diagnostics.some(({ severity }) => severity === 'error') };

  state.buildOutput = ref(out);
  state.buildBreakdown = computePakBreakdown(state.project, out);
  state.lastBuiltAt = nowStamp();

  appendLog(
    state,
    'Build',
    out.ok ? 'success' : 'error',
    out.ok
      ? `Packed in memory: boot.pak (${out.bootPak.byteLength.toLocaleString()} B), ${Object.keys(out.localePaks).length} locale archive(s), ${out.extractedLines.length} dialogue line(s).`
      : `Packing found ${out.diagnostics.filter((d) => d.severity === 'error').length} error(s).`,
  );

  return out;
}

export function toggleBuildTarget(
  state: StudioState,
  target: TargetPlatformId,
  enabled: boolean,
): void {
  setManifestValue(state, ['targets', target], enabled);
}

/** Sets the shape of the game in a desktop window. An empty one fills the window, which leaves no bars to color. */
export function setAspectRatio(state: StudioState, aspectRatio: string): void {
  if (aspectRatio === '') setManifestValue(state, ['display', 'desktop', 'letterboxColor'], undefined);
  setManifestValue(state, ['display', 'desktop', 'aspectRatio'], aspectRatio || undefined);
}

export async function refreshDoctorDiagnostics(
  state: StudioState,
): Promise<DoctorReport> {
  const report = await runPerryDoctor();
  state.doctorReport = report;
  return report;
}

export function requestPlayFromCursorLine(
  state: StudioState,
  line: number,
): void {
  state.activeMode = 'workspace';
  state.isPlaying = true;
  state.previewShowsDialogue = true;
  state.playFromLineRequest = { line, nonce: Date.now() };
  appendLog(state, 'VM', 'info', `Starting the dialogue preview from line ${line}.`);
}

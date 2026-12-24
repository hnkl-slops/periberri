import type { BuildSettings } from '@periberri/builder';
import type { DoctorReport, LevelSnapshotEntry } from '../types/project.ts';
import {
  deleteBrowserProjectFile,
  hasBrowserProject,
  readBrowserProject,
  renameBrowserProjectPath,
  writeBrowserProject,
  writeBrowserProjectFile,
} from './browserStorage.ts';

interface TauriInternals {
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  transformCallback(callback: (payload: unknown) => void, once?: boolean): number;
}

function getTauriInternals(): TauriInternals | null {
  if (typeof window === 'undefined') return null;
  const w = window as unknown as { __TAURI_INTERNALS__?: TauriInternals };
  return w.__TAURI_INTERNALS__ ?? null;
}

export function isTauriEnvironment(): boolean {
  return getTauriInternals() !== null;
}

/**
 * Syncs native Tauri v2 window chrome theme & background color on macOS/Windows
 * so traffic lights and window titlebar match Light/Dark mode.
 */
export async function syncNativeWindowTheme(
  theme: 'light' | 'dark',
): Promise<void> {
  const tauri = getTauriInternals();
  if (!tauri) return;
  try {
    await tauri.invoke('plugin:window|set_theme', {
      label: 'main',
      value: theme,
    });
  } catch {
    // Ignore when permission or platform doesn't support dynamic window theme
  }
  try {
    await tauri.invoke('plugin:window|set_background_color', {
      label: 'main',
      value: theme === 'dark' ? [30, 31, 36, 255] : [255, 255, 255, 255],
    });
  } catch {
    // Ignore when unsupported
  }
}

/** Moves the desktop window so that its top left corner is at `x`, `y` in logical screen pixels. */
export async function moveNativeWindow(x: number, y: number): Promise<void> {
  try {
    await getTauriInternals()?.invoke('plugin:window|set_position', {
      label: 'main',
      value: { Logical: { x, y } },
    });
  } catch (error) {
    console.error('Could not move the window', error);
  }
}

/**
 * Calls `onEvent` with what comes with each `event` that the main window, or the page in it, gets. Returns the
 * function that stops listening.
 */
async function listenToWindow<Payload>(
  tauri: TauriInternals,
  event: string,
  onEvent: (payload: Payload) => void,
  kind: 'Window' | 'Webview' = 'Window',
): Promise<() => Promise<void>> {
  const eventId = await tauri.invoke<number>('plugin:event|listen', {
    event,
    target: { kind, label: 'main' },
    handler: tauri.transformCallback((message) => onEvent((message as { payload: Payload }).payload)),
  });
  return async () => {
    const events = (window as unknown as {
      __TAURI_EVENT_PLUGIN_INTERNALS__?: { unregisterListener(event: string, eventId: number): void };
    }).__TAURI_EVENT_PLUGIN_INTERNALS__;
    events?.unregisterListener(event, eventId);
    await tauri.invoke('plugin:event|unlisten', { event, eventId });
  };
}

/**
 * Makes closing the main window wait for `mayClose`. The window closes only when it resolves to `true`. Tauri keeps a
 * window open while its page listens for this request, so Studio listens only while there is something to lose.
 * Returns the function that stops listening, or `null` outside the desktop app.
 */
export async function holdWindowClose(mayClose: () => Promise<boolean>): Promise<(() => Promise<void>) | null> {
  const tauri = getTauriInternals();
  if (!tauri) return null;
  return listenToWindow(tauri, 'tauri://close-requested', () => {
    void mayClose().then((close) => {
      if (close) void tauri.invoke('plugin:window|destroy', { label: 'main' });
    });
  });
}

/** Files of another program dragged over the page. `x` and `y` are in CSS pixels from its top left corner. */
export type FileDragEvent =
  | { kind: 'over'; x: number; y: number }
  | { kind: 'drop'; x: number; y: number; paths: string[] }
  | { kind: 'leave' };

/**
 * Calls `onEvent` while files are dragged over the page. The desktop app keeps such drags from the page's own drag
 * events, and tells the paths that those leave out. Returns the function that stops listening, or `null` outside the
 * desktop app.
 */
export async function listenToFileDrags(onEvent: (event: FileDragEvent) => void): Promise<(() => void) | null> {
  const tauri = getTauriInternals();
  if (!tauri) return null;
  type Drag = { position: { x: number; y: number }; paths: string[] };
  const toPagePoint = ({ position }: Drag) => {
    // Only Windows tells the position in pixels of the screen.
    const scale = /Windows/.test(navigator.userAgent) ? window.devicePixelRatio : 1;
    return { x: position.x / scale, y: position.y / scale };
  };
  const stops = await Promise.all([
    listenToWindow<Drag>(tauri, 'tauri://drag-over', (drag) => onEvent({ kind: 'over', ...toPagePoint(drag) }), 'Webview'),
    listenToWindow<Drag>(
      tauri,
      'tauri://drag-drop',
      (drag) => onEvent({ kind: 'drop', ...toPagePoint(drag), paths: drag.paths }),
      'Webview',
    ),
    listenToWindow(tauri, 'tauri://drag-leave', () => onEvent({ kind: 'leave' }), 'Webview'),
  ]);
  return () => {
    for (const stop of stops) void stop();
  };
}

export function hasWebGpuSupport(): boolean {
  if (typeof navigator === 'undefined') return false;
  return 'gpu' in navigator;
}

export interface WorkspaceInfoResult {
  projectsRoot: string;
  examplesRoot: string | null;
  tauriRuntime: boolean;
}

export async function getWorkspaceInfo(): Promise<WorkspaceInfoResult> {
  const tauri = getTauriInternals();
  if (tauri) {
    try {
      const info = await tauri.invoke<{
        projects_root: string;
        examples_root?: string | null;
      }>('workspace_info');
      return {
        projectsRoot: info.projects_root,
        examplesRoot: info.examples_root ?? null,
        tauriRuntime: true,
      };
    } catch {
      // Fall through if preview shell doesn't register workspace_info
    }
  }
  return {
    projectsRoot: '.periberri-studio/projects',
    examplesRoot: 'examples',
    tauriRuntime: false,
  };
}

/**
 * Where a project's files went. `browser-storage` is the browser's private file system, which keeps them across
 * reloads where Studio cannot write files. `memory-sandbox` means they were kept nowhere.
 */
export type ProjectStorage = 'tauri-fs' | 'browser-storage' | 'memory-sandbox';

/** What the desktop app answers when a new project would go into a folder that holds other files. */
const FOLDER_NOT_EMPTY = 'folder-not-empty';

export type MaterializeProjectResult =
  | { ok: true; rootPath: string; via: ProjectStorage }
  | { ok: false; reason: 'folder-not-empty' }
  | { ok: false; reason: 'failed'; error: string };

/**
 * Lets the user choose a folder in the dialog of the system, which opens at `startIn` when that folder exists.
 * Returns `null` when the user cancels. Only the desktop app has the dialog.
 */
export async function chooseFolder(startIn: string): Promise<string | null> {
  return (await getTauriInternals()?.invoke<string | null>('choose_folder', { startIn })) ?? null;
}

/**
 * Lets the user choose a file whose name ends with one of `formats`, such as `.png`, in the dialog of the system.
 * Returns `null` when the user cancels. Only the desktop app has the dialog.
 */
export async function chooseFile(formats: readonly string[]): Promise<string | null> {
  return (await getTauriInternals()?.invoke<string | null>('choose_file', { formats })) ?? null;
}

/**
 * Writes a new project's files to `rootPath`, which must not hold files yet. Outside the desktop app, the browser
 * keeps them in its private file system.
 */
export async function materializeProjectOnDisk(
  rootPath: string,
  files: Array<{ path: string; content: string }>,
): Promise<MaterializeProjectResult> {
  const tauri = getTauriInternals();
  try {
    if (tauri) {
      await tauri.invoke('materialize_project', { projectDir: rootPath, files });
      return { ok: true, rootPath, via: 'tauri-fs' };
    }
    if (await hasBrowserProject(rootPath)) return { ok: false, reason: 'folder-not-empty' };
    const kept = await writeBrowserProject(rootPath, files);
    return { ok: true, rootPath, via: kept ? 'browser-storage' : 'memory-sandbox' };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    return error === FOLDER_NOT_EMPTY ? { ok: false, reason: 'folder-not-empty' } : { ok: false, reason: 'failed', error };
  }
}

/** Where saving the project at `rootPath` puts its files. */
export async function projectStorageAt(rootPath: string): Promise<ProjectStorage> {
  if (getTauriInternals()) return 'tauri-fs';
  return (await hasBrowserProject(rootPath)) ? 'browser-storage' : 'memory-sandbox';
}

/** Reads a project folder. Outside the desktop app, reads the project the browser keeps there, if any. */
export async function readProjectDirectoryOnDisk(
  projectDir: string,
): Promise<Array<{ path: string; content: string }> | null> {
  const tauri = getTauriInternals();
  if (!tauri) return readBrowserProject(projectDir);
  return tauri.invoke<Array<{ path: string; content: string }>>(
    'read_project_dir',
    { projectDir },
  );
}

/** What a project folder on disk holds now. */
export interface ProjectDiskState {
  files: { path: string; content: string }[];
  /** Text files that are there but could not be read, as while another program writes them. */
  unreadable: string[];
  /** A stamp of each asset, by its path from the project. It differs once the file has changed. */
  assets: Record<string, string>;
}

/** Whether another program can change the project at `rootPath`, and Studio can tell. */
async function isWatchable(rootPath: string): Promise<boolean> {
  if (getTauriInternals()) return true;
  // In a browser, only the server of `pnpm studio:dev` reads the disk.
  return import.meta.env.DEV && typeof EventSource !== 'undefined' && !(await hasBrowserProject(rootPath));
}

/**
 * Reads what the project folder at `rootPath` holds on disk. Returns `null` for a project that `watchProjectFolder`
 * cannot watch. Throws when the folder cannot be read.
 */
export async function readProjectDisk(rootPath: string): Promise<ProjectDiskState | null> {
  const tauri = getTauriInternals();
  if (tauri) return tauri.invoke<ProjectDiskState>('read_project_disk', { projectDir: rootPath });
  if (!(await isWatchable(rootPath))) return null;
  return fetchFromStudioServer<ProjectDiskState>('disk', { projectDir: rootPath });
}

/**
 * Calls `onChange` after files of the project at `rootPath` changed on disk, by Studio or by another program. Returns
 * the function that stops watching, or `null` for a project that only the browser holds.
 */
export async function watchProjectFolder(rootPath: string, onChange: () => void): Promise<(() => void) | null> {
  const tauri = getTauriInternals();
  if (tauri) {
    const stopListening = await listenToWindow(tauri, 'project-changed', onChange);
    try {
      const id = await tauri.invoke<number>('watch_project_dir', { projectDir: rootPath });
      return () => {
        void stopListening();
        void tauri.invoke('unwatch_project', { id });
      };
    } catch (err) {
      void stopListening();
      throw err;
    }
  }
  if (!(await isWatchable(rootPath))) return null;
  const changes = new EventSource(`/__periberri_preview/changes?projectDir=${encodeURIComponent(rootPath)}`);
  changes.onmessage = onChange;
  // It connects again after the server restarted, and may have missed changes meanwhile.
  changes.onopen = onChange;
  return () => changes.close();
}

export interface AtomicSaveResult {
  ok: boolean;
  bytesWritten: number;
  via: ProjectStorage;
  error?: string;
  /** What another program did to the file since Studio last saw it. The file was left alone then. */
  conflict?: 'changed' | 'deleted';
}

/** What the desktop app answers instead of saving over what another program did. */
const SAVE_CONFLICTS: Readonly<Record<string, AtomicSaveResult['conflict']>> = {
  'changed-on-disk': 'changed',
  'deleted-on-disk': 'deleted',
};

/**
 * Saves one file of a project. `expected` is the text Studio last saw in the file on disk, or `undefined` when it saw
 * no such file. The desktop app leaves a file alone that holds something else by now.
 */
export async function atomicSaveProjectFile(
  rootPath: string,
  relativePath: string,
  content: string,
  expected: string | undefined,
): Promise<AtomicSaveResult> {
  const tauri = getTauriInternals();
  if (tauri) {
    try {
      const fullPath = `${rootPath.replace(/\/$/, '')}/${relativePath}`;
      const bytesWritten = await tauri.invoke<number>('save_project_file', {
        path: fullPath,
        content,
        expected: expected ?? null,
      });
      return { ok: true, bytesWritten, via: 'tauri-fs' };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      return { ok: false, bytesWritten: 0, via: 'tauri-fs', error, conflict: SAVE_CONFLICTS[error] };
    }
  }

  const bytesWritten = new TextEncoder().encode(content).byteLength;
  try {
    if (await writeBrowserProjectFile(rootPath, relativePath, content)) {
      return { ok: true, bytesWritten, via: 'browser-storage' };
    }
  } catch (err) {
    return { ok: false, bytesWritten: 0, via: 'browser-storage', error: err instanceof Error ? err.message : String(err) };
  }
  return { ok: true, bytesWritten, via: 'memory-sandbox' };
}

/**
 * Moves a file or folder of the project at `rootPath` where its files are kept: on disk in the desktop app, or in the
 * browser's private file system. Returns why it failed, or `null`.
 */
export async function renameProjectPathInStorage(rootPath: string, from: string, to: string): Promise<string | null> {
  try {
    const tauri = getTauriInternals();
    if (tauri) await tauri.invoke('rename_project_path', { projectDir: rootPath, from, to });
    else await renameBrowserProjectPath(rootPath, from, to);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** Removes one file of the project at `rootPath` where its files are kept. Returns why it failed, or `null`. */
export async function deleteProjectFileInStorage(rootPath: string, path: string): Promise<string | null> {
  try {
    const tauri = getTauriInternals();
    if (tauri) await tauri.invoke('delete_project_file', { projectDir: rootPath, path });
    else await deleteBrowserProjectFile(rootPath, path);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

export interface CopyOutcome {
  copied: string[];
  /** Files that were there already. Nothing was copied then. */
  existing: string[];
}

/**
 * Copies the files and folders at `sources` into `folder` of the project at `rootPath`, which is empty for the project
 * folder itself. Without `replace`, it copies nothing when a file is there already or among `unsaved`. Only the
 * desktop app can do it.
 */
export async function copyIntoProjectOnDisk(
  rootPath: string,
  sources: readonly string[],
  folder: string,
  unsaved: readonly string[],
  replace: boolean,
): Promise<CopyOutcome> {
  const tauri = getTauriInternals();
  if (!tauri) throw new Error('Copying files needs the desktop app.');
  return tauri.invoke<CopyOutcome>('copy_into_project', { projectDir: rootPath, sources, folder, unsaved, replace });
}

/** Lists every file of the project at `rootPath` by its path. The list is empty where Studio cannot read the folder. */
export async function listProjectFiles(rootPath: string): Promise<string[]> {
  const query = { projectDir: rootPath };
  const files = await (getTauriInternals()?.invoke<string[]>('list_project_files', query).catch(() => null) ??
    fetchFromStudioServer<string[]>('file-list', query));
  return files ?? [];
}

/** One file of a project that the page can load. */
export interface ProjectAsset {
  /** The path from the project's root, such as `content/main/assets/audio/knock.wav`. */
  path: string;
  /** Where the page can load the file from. */
  url: string;
}

/**
 * Lists the assets of the project at `rootPath`. The list is empty where Studio cannot read them: in a
 * browser without the local Studio server, and for projects the browser keeps, which hold text only.
 */
export async function listProjectAssets(rootPath: string): Promise<ProjectAsset[]> {
  const tauri = getTauriInternals();
  const list = tauri
    ? await tauri.invoke<ProjectAssetList>('list_project_assets', { projectDir: rootPath })
    : await fetchFromStudioServer<ProjectAssetList>('asset-list', { projectDir: rootPath });
  return (list?.files ?? [])
    .map((file) => ({ path: file, url: list!.base_url + encodePath(file) }))
    .toSorted(compareAssets);
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

function compareAssets(a: ProjectAsset, b: ProjectAsset): number {
  return a.path.localeCompare(b.path, undefined, { numeric: true });
}

interface ProjectAssetList {
  base_url: string;
  /** Paths from the project's root. */
  files: string[];
}

/** The files of a project that can be the icon of its app. */
export interface ProjectIcons {
  files: ProjectAsset[];
  /** The icon that was asked about, when a build would not find it. */
  missingPath: string | null;
}

/**
 * Lists the files of the project at `rootPath` that can be the icon of its app, and checks that `current`, the icon
 * the project names now, is there. Returns `null` where Studio cannot read the files of the project.
 */
export async function listProjectIcons(rootPath: string, current: string): Promise<ProjectIcons | null> {
  const query = { projectDir: rootPath, current };
  const tauri = getTauriInternals();
  const list = tauri
    ? await tauri.invoke<ProjectIconList>('list_project_icons', query).catch(() => null)
    : await fetchFromStudioServer<ProjectIconList>('icon-list', query);
  return (
    list && {
      files: list.files.map((path) => ({ path, url: `${list.base_url}${encodePath(path)}?icon` })).toSorted(compareAssets),
      missingPath: current === '' || list.current_exists ? null : current,
    }
  );
}

interface ProjectIconList {
  base_url: string;
  /** Paths from the project's root. */
  files: string[];
  current_exists: boolean;
}

/** Asks the local Studio server, which reads projects for a Studio that runs in a browser. `null` without one. */
async function fetchFromStudioServer<Answer>(name: string, query: Record<string, string>): Promise<Answer | null> {
  const address = `/__periberri_preview/${name}?${new URLSearchParams(query)}`;
  // The page can outlive the server it came from.
  const response = await fetch(address).catch(() => null);
  // A static host answers an unknown address with its page.
  const isAnswer = response?.ok && response.headers.get('Content-Type')?.startsWith('application/json');
  return isAnswer ? ((await response.json()) as Answer) : null;
}

export interface ProjectBuildResult {
  ok: boolean;
  /** The lines the build printed. */
  logs: string[];
}

/** Runs the pipeline of the project on disk and packs it into `dist/`. `pakKey` is the encryption passphrase. */
export async function buildProjectOnDisk(rootPath: string, pakKey: string | null): Promise<ProjectBuildResult> {
  const tauri = getTauriInternals();
  if (!tauri) {
    return { ok: false, logs: ['Building needs the desktop app (`pnpm studio:tauri`).'] };
  }
  try {
    const { ok, output } = await tauri.invoke<{ ok: boolean; output: string }>('build_project_dir', {
      projectDir: rootPath,
      pakKey,
    });
    return { ok, logs: output.split('\n').filter(Boolean) };
  } catch (err) {
    return { ok: false, logs: [err instanceof Error ? err.message : String(err)] };
  }
}

export interface ProjectTestResult {
  ok: boolean;
  /** Everything Vitest printed. */
  output: string;
  /** The test files that ran, by their path in the project. */
  files: Array<{ path: string; passed: boolean }>;
}

/**
 * Runs the `*.test.ts` and `*.test.tsx` files of the project on disk with the Vitest that Studio carries. `path` is
 * the file or folder in the project to run, or `''` for all of it.
 */
export async function runProjectTestsOnDisk(rootPath: string, path: string): Promise<ProjectTestResult> {
  const tauri = getTauriInternals();
  if (!tauri) {
    return { ok: false, output: 'Running tests needs the desktop app (`pnpm studio:tauri`).', files: [] };
  }
  try {
    return await tauri.invoke<ProjectTestResult>('run_project_tests', { projectDir: rootPath, path });
  } catch (err) {
    return { ok: false, output: err instanceof Error ? err.message : String(err), files: [] };
  }
}

export async function persistLevelSnapshot(
  rootPath: string,
  levelName: string,
  snapshot: LevelSnapshotEntry,
): Promise<{ persistedVia: 'tauri-sqlite' | 'memory-sandbox' }> {
  const tauri = getTauriInternals();
  if (tauri) {
    try {
      await tauri.invoke('save_level_snapshot', {
        projectDir: rootPath,
        levelName,
        label: snapshot.label,
        jsonPayload: JSON.stringify(snapshot.data),
      });
      return { persistedVia: 'tauri-sqlite' };
    } catch {
      // Fallback
    }
  }
  return { persistedVia: 'memory-sandbox' };
}

export async function runPerryDoctor(): Promise<DoctorReport> {
  const webGpuAvailable = hasWebGpuSupport();
  const tauriRuntime = isTauriEnvironment();
  const checkedAt = new Date().toLocaleTimeString();
  const tauri = getTauriInternals();

  if (tauri) {
    try {
      const nativeReport = await tauri.invoke<{
        host_os: string;
        host_arch: string;
        checks: DoctorReport['checks'];
      }>('run_perry_doctor');
      return {
        hostOs: nativeReport.host_os,
        hostArch: nativeReport.host_arch,
        webGpuAvailable,
        tauriRuntime: true,
        checkedAt,
        checks: [
          ...nativeReport.checks,
          {
            id: 'webgpu',
            label: 'WebGPU Viewport',
            status: webGpuAvailable ? 'ok' : 'warning',
            version: webGpuAvailable ? 'navigator.gpu' : 'Canvas2D',
            detail: webGpuAvailable
              ? 'Hardware WebGPU available.'
              : 'Using Canvas2D viewport fallback.',
          },
        ],
      };
    } catch {
      // Fall through to browser preview report
    }
  }

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const hostOs = ua.includes('Mac')
    ? 'macos'
    : ua.includes('Windows')
      ? 'windows'
      : 'linux';

  return {
    hostOs,
    hostArch: 'browser',
    webGpuAvailable,
    tauriRuntime,
    checkedAt,
    checks: [
      {
        id: 'webgpu',
        label: 'WebGPU Viewport',
        status: webGpuAvailable ? 'ok' : 'warning',
        version: webGpuAvailable ? 'navigator.gpu' : 'Canvas2D',
        detail: webGpuAvailable
          ? 'Browser WebGPU available.'
          : 'Using Canvas2D viewport fallback.',
      },
      {
        id: 'perry',
        label: 'Perry Compiler',
        status: 'warning',
        version: 'Browser preview',
        detail: 'Run PeriBerri Studio desktop app (`pnpm studio:tauri`) for native builds.',
      },
    ],
  };
}

export interface NativePreviewResult {
  launched: boolean;
  message: string;
  /** The step that ran last, followed by its exit code and everything it printed. */
  details: string[];
}

/** How many modules of the game the compiler has got to. */
export interface NativeCompileProgress {
  reached: number;
  total: number;
}

/**
 * Compiles the project's `entryScript` ahead of time and runs it in its own wgpu window. Calls `onProgress` while it
 * compiles. The devtools of the game take `theme`.
 */
export async function launchNativePreview(
  rootPath: string,
  appName: string,
  theme: 'light' | 'dark',
  onProgress: (progress: NativeCompileProgress) => void,
): Promise<NativePreviewResult> {
  const tauri = getTauriInternals();
  if (!tauri) {
    return {
      launched: false,
      message: 'Run Native requires the desktop app (`pnpm studio:tauri`).',
      details: [],
    };
  }
  let stopListening: (() => Promise<void>) | undefined;
  try {
    stopListening = await listenToWindow(tauri, 'native-compile-progress', onProgress);
    const res = await tauri.invoke<{
      launched: boolean;
      command: string;
      message: string;
      stdout: string;
      stderr: string;
      exit_code: number | null;
    }>('launch_native_preview', { projectDir: rootPath, appName, theme });
    return {
      launched: res.launched,
      message: res.message,
      details: [
        `$ ${res.command}`,
        ...(res.exit_code === null ? [] : [`exit code: ${res.exit_code}`]),
        ...[res.stdout, res.stderr].map((text) => text.trim()).filter(Boolean),
      ],
    };
  } catch (err) {
    return {
      launched: false,
      message: err instanceof Error ? err.message : String(err),
      details: [],
    };
  } finally {
    await stopListening?.();
  }
}

/** Opens one of the `links` of a `DoctorCheckItem` in the browser. */
export async function openHelpLink(url: string): Promise<void> {
  await getTauriInternals()?.invoke('open_help_link', { url });
}

export async function setNativeCursorLock(
  locked: boolean,
  centerX?: number | null,
  centerY?: number | null,
): Promise<boolean> {
  const tauri = getTauriInternals();
  if (!tauri) return false;
  try {
    return await tauri.invoke<boolean>('set_cursor_lock', {
      locked,
      centerX: centerX ?? null,
      centerY: centerY ?? null,
    });
  } catch {
    return false;
  }
}

export interface CompilePreviewBundleInput {
  projectDir: string;
  entryScript?: string;
  overlayFiles: Array<{ path: string; content: string }>;
}

export interface CompilePreviewBundleResult {
  ok: boolean;
  frameUrl?: string;
  html?: string;
  entryScript?: string;
  error?: string;
}

/**
 * Compiles any opened PeriBerri project's `entryScript` + in-memory editor overlays
 * via the local Studio preview server (`/__periberri_preview/compile`, same secure origin)
 * or via Tauri's `bundle_project_preview` IPC fallback in production desktop builds.
 */
export async function compileProjectPreviewBundle(
  input: CompilePreviewBundleInput,
): Promise<CompilePreviewBundleResult> {
  if (typeof fetch === 'function') {
    try {
      const resp = await fetch('/__periberri_preview/compile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      if (resp.ok) {
        const json = (await resp.json()) as {
          ok: boolean;
          frameUrl?: string;
          entryScript?: string;
          error?: string;
        };
        return json;
      }
    } catch {
      // Fall through to Tauri IPC in production desktop bundle
    }
  }

  const tauri = getTauriInternals();
  if (tauri) {
    try {
      const out = await tauri.invoke<{
        ok: boolean;
        html: string;
        entry_script: string;
        error?: string | null;
      }>('bundle_project_preview', {
        projectDir: input.projectDir,
        entryScript: input.entryScript ?? null,
        overlayFiles: input.overlayFiles,
      });
      return {
        ok: out.ok,
        html: out.html,
        entryScript: out.entry_script,
        error: out.error ?? undefined,
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return {
    ok: false,
    error: 'Preview compiler endpoint is unavailable in static non-dev mode.',
  };
}

/** An edited `.ui.tsx` file as a module that the running preview takes. */
export interface UiLayerModule {
  readonly path: string;
  /** The component to put in place of the running one, or `null` in a file without a layer. */
  readonly name: string | null;
  readonly code: string;
}

/**
 * Makes the `.ui.tsx` files at `changed`, and those among `files` that import them, into modules for the running preview.
 * `null` while one of them does not parse, as when it is being typed.
 */
export async function bundleUiLayers(input: {
  projectDir: string;
  files: readonly { path: string; source: string }[];
  changed: readonly string[];
}): Promise<UiLayerModule[] | null> {
  const request = JSON.stringify(input);
  const tauri = getTauriInternals();
  const answer = tauri
    ? await tauri.invoke<string>('bundle_ui_layers', { request })
    : await fetch('/__periberri_preview/ui-layers', { method: 'POST', body: request }).then((response) => response.text());
  return (JSON.parse(answer) as { layers?: UiLayerModule[] }).layers ?? null;
}

export interface PerryCompileResult {
  ok: boolean;
  command: string;
  bundlePath?: string;
  logs: string[];
}

export async function runPerryCompile(
  rootPath: string,
  target: string,
  settings: BuildSettings,
): Promise<PerryCompileResult> {
  const tauri = getTauriInternals();
  if (tauri) {
    try {
      const res = await tauri.invoke<{
        ok: boolean;
        command: string;
        bundle_path?: string | null;
        stdout: string;
        stderr: string;
      }>('run_perry_compile', {
        projectDir: rootPath,
        appSlug: settings.appSlug,
        target,
        embedPak: settings.embedPak,
        enableSteam: settings.steamworks,
        bundle: settings.bundle,
      });
      return {
        ok: res.ok,
        command: res.command,
        bundlePath: res.bundle_path ?? undefined,
        logs: [...res.stdout.split('\n'), ...res.stderr.split('\n')].filter(
          Boolean,
        ),
      };
    } catch (err) {
      return {
        ok: false,
        command: 'run_perry_compile',
        logs: [err instanceof Error ? err.message : String(err)],
      };
    }
  }

  return {
    ok: false,
    command: 'run_perry_compile',
    logs: ['Building requires the desktop app (`pnpm studio:tauri`).'],
  };
}

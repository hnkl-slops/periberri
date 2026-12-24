import { BoxSelect, Drone, FileCode, LoaderCircle, RotateCcw, SquareMousePointer, TriangleAlert, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSnapshot } from 'valtio';
import {
  bundleUiLayers,
  compileProjectPreviewBundle,
  setNativeCursorLock,
} from '../bridge/tauriBridge.ts';
import {
  appendLog,
  openFileInScriptEditor,
  serializeProjectDiskFiles,
  studioStore,
  NO_PREVIEW_UI,
  type PickedElement,
  type PreviewElement,
  type PreviewEntity,
  type PreviewUi,
  type PreviewWorldSnapshot,
} from '../state/studioStore.ts';
import { IconButton } from './IconButton.tsx';
import { Tooltip } from './Tooltip.tsx';
import { sceneFingerprint, type OpenedProject } from '../data/studioProject.ts';
import type { RuntimeComponentMeta } from '../types/project.ts';
import { UI_LAYER_PREFIX } from '../state/sceneEditing.ts';
import { MANIFEST_FILE, SCENE_FILE_SUFFIX, THEME_FILE, UI_LAYER_FILE_SUFFIX, createSceneYaml, listSceneUiLayers, selectUiComponents, setManifestYamlValue } from '@periberri/builder';
import { getProjectMetadata } from '../feats/symbol-indexing/index.ts';
import { locateElement, uiPartTreeId, type FoundElement } from '../state/uiLayerEditing.ts';
import { readThemeJson } from '../state/uiTheme.ts';
import { translateStatic, useTranslation } from '../locales/index.ts';

export interface ProjectRuntimeViewportProps {
  /** Whether the viewport is on the screen. The game stands still behind another tab. */
  readonly active: boolean;
  /** Controls at the left end of the bottom status bar. */
  readonly leadingSlot?: React.ReactNode;
}

/** An error the running game reported, with its stack mapped back to the project's files. */
interface RuntimeError {
  message: string;
  stack: string;
  /** The first place in the project's own files, or `null` when the error came from elsewhere. */
  location: { file: string; line: number; column: number } | null;
}

/** The components in JSX that the scene lists. The start code of a preview has only these. */
function readUsedUiComponents({ scene }: OpenedProject): string {
  const { uiComponents } = getProjectMetadata(studioStore);
  const names = listSceneUiLayers(scene ? [scene.definition] : []);
  return JSON.stringify(selectUiComponents(names, uiComponents).map(({ path, name }) => [path, name]).sort());
}

/** What the running game can take over from the editor without a new build. */
interface LiveEdits {
  sceneJson?: string;
  themeJson?: string;
}

function readLiveEdits({ scene, files }: OpenedProject): LiveEdits {
  return {
    sceneJson: scene ? sceneFingerprint(scene.definition) : undefined,
    // Without the file the game goes back to the look its code gives.
    themeJson: readThemeJson(files[THEME_FILE]?.content ?? '') ?? undefined,
  };
}

/** The texts of the UI layers by path, which the running game takes over one by one. */
const readUiLayerTexts = ({ files }: Pick<OpenedProject, 'files'>): Record<string, string> =>
  Object.fromEntries(Object.values(files).flatMap(({ path, content }) => (path.endsWith(UI_LAYER_FILE_SUFFIX) ? [[path, content]] : [])));

/** The row of the Scene Tree for the UI layer that `element` is in, or for the whole UI. */
function findTreeIdOfElement({ id, ancestors, part }: PickedElement): string {
  if (part) return uiPartTreeId(part.layer, part.path);
  const layer = [id ?? '', ...ancestors].find((name) => name.startsWith('layer:'))?.slice('layer:'.length);
  const inScene = studioStore.project.scene?.definition.ui?.some((entry) => (typeof entry === 'string' ? entry : entry.id) === layer);
  return layer !== undefined && inScene ? `${UI_LAYER_PREFIX}${layer}` : 'group-ui';
}

/** Everything a build is made of besides the live edits, to tell whether the running game is behind the editor. */
function readSources({ manifest, files }: OpenedProject): string {
  return JSON.stringify([manifest, Object.values(files).filter(({ path }) => path !== THEME_FILE && !path.endsWith(UI_LAYER_FILE_SUFFIX))]);
}

/** Terminal color codes that the bundler puts into its error text. */
const ANSI_COLOR = /\u001b\[[\d;]*m/g;

/**
 * Bundles and executes the PeriBerri project opened in `studioStore.project`
 * (`project.rootPath` + `project.manifest.entryScript` + in-memory edited files and scene)
 * inside an isolated same-origin runtime frame.
 */
export function ProjectRuntimeViewport({
  active,
  leadingSlot,
}: ProjectRuntimeViewportProps) {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const blobUrlRef = useRef<string | null>(null);
  /** The edits the game in the frame has, or `null` while it cannot take any because it is still starting. */
  const shownEditsRef = useRef<LiveEdits | null>(null);
  /** The edits that went into the last build. */
  const builtEditsRef = useRef<LiveEdits>({});
  const builtSourcesRef = useRef('');
  const isSendingLayersRef = useRef(false);
  /** `readUsedUiComponents` of the last build. */
  const builtComponentsRef = useRef('');

  const [frameSrc, setFrameSrc] = useState<string | null>(null);
  const [compiling, setCompiling] = useState(false);
  const [compileError, setCompileError] = useState<string | null>(null);
  const [runtimeError, setRuntimeError] = useState<RuntimeError | null>(null);
  const [resolvedEntry, setResolvedEntry] = useState<string>(
    snap.project.manifest.entryScript ?? '',
  );
  const [has3dView, setHas3dView] = useState(false);
  /** Whether the preview knows where the entities of the scene are in its picture. */
  const [showsEntities, setShowsEntities] = useState(false);
  /** Whether the paused game is seen from above, through a camera the user moves. */
  const [overview, setOverview] = useState(false);
  const [manualReloadNonce, setManualReloadNonce] = useState(0);

  const revokeBlobUrl = useCallback(() => {
    if (blobUrlRef.current) {
      URL.revokeObjectURL(blobUrlRef.current);
      blobUrlRef.current = null;
    }
  }, []);

  const inspected = snap.selectedTreeIds.length === 1 ? snap.selectedTreeIds[0]! : null;
  const sendControlRef = useRef(() => {});
  sendControlRef.current = () => {
    iframeRef.current?.contentWindow?.postMessage(
      {
        type: 'periberri:studio-control',
        isPlaying: snap.isPlaying && active,
        shown: active,
        inspect: inspected,
        locale: snap.activePreviewLocale,
        picking: snap.picking,
      },
      '*',
    );
  };

  /** Sends the running game the edits it does not have yet. */
  const sendLiveEdits = useCallback(() => {
    const shown = shownEditsRef.current;
    if (!shown) return;
    const missing = JSON.parse(readUsedUiComponents(studioStore.project)) as string[][];
    if (missing.some((component) => !builtComponentsRef.current.includes(JSON.stringify(component)))) {
      setManualReloadNonce((n) => n + 1);
      return;
    }
    const { sceneJson, themeJson } = readLiveEdits(studioStore.project);
    const edits: LiveEdits = {
      ...(sceneJson !== shown.sceneJson && { sceneJson }),
      // It cannot be read while someone types in it.
      ...(themeJson !== undefined && themeJson !== shown.themeJson && { themeJson }),
    };
    if (Object.keys(edits).length === 0) return;
    shownEditsRef.current = { ...shown, ...edits };
    iframeRef.current?.contentWindow?.postMessage({ type: 'periberri:studio-control', ...edits }, '*');
  }, []);

  useEffect(sendLiveEdits, [snap.project.scene?.definition, snap.project.files[THEME_FILE]?.content, sendLiveEdits]);

  /** Puts the edited UI layers into the running game. While one is made, later edits wait and then go together. */
  const sendUiLayers = useCallback(async () => {
    if (isSendingLayersRef.current) return;
    isSendingLayersRef.current = true;
    try {
      while (shownEditsRef.current) {
        const { project } = studioStore;
        const shown = studioStore.previewUiLayers;
        const texts = readUiLayerTexts(project);
        const files = Object.entries(texts).map(([path, source]) => ({ path, source }));
        const changed = files.filter(({ path, source }) => shown[path] !== source).map(({ path }) => path);
        if (changed.length === 0) return;
        const layers = await bundleUiLayers({ projectDir: project.rootPath, files, changed });
        // Another build has taken the place of the game, or the text is not complete, as when it is being typed.
        if (shown !== studioStore.previewUiLayers || layers === null) return;
        studioStore.previewUiLayers = texts;
        studioStore.previewElements = null;
        setRuntimeError(null);
        iframeRef.current?.contentWindow?.postMessage({ type: 'periberri:studio-control', uiLayers: layers }, '*');
      }
    } catch (error) {
      appendLog(studioStore, 'VM', 'error', String(error));
    } finally {
      isSendingLayersRef.current = false;
    }
  }, []);

  const layerTexts = JSON.stringify(readUiLayerTexts(snap.project));
  useEffect(() => void sendUiLayers(), [layerTexts, sendUiLayers]);

  // Compile the currently opened project's entryScript + in-memory editor overlays
  useEffect(() => {
    if (typeof window === 'undefined') return;
    let cancelled = false;

    const currentProject = studioStore.project;
    setCompiling(true);
    setCompileError(null);
    setRuntimeError(null);

    const builtEdits = readLiveEdits(currentProject);
    builtSourcesRef.current = readSources(currentProject);
    builtComponentsRef.current = readUsedUiComponents(currentProject);
    const builtLayers = readUiLayerTexts(currentProject);

    void compileProjectPreviewBundle({
      projectDir: currentProject.rootPath,
      entryScript: currentProject.manifest.entryScript,
      overlayFiles: serializeProjectDiskFiles(currentProject).map((file) => {
        const { scene, manifest } = currentProject;
        // The game tells which entity was clicked by its id, so it needs those that are not saved too.
        if (file.path === scene?.path) return { ...file, content: createSceneYaml(scene.definition) };
        // The preview starts in the open scene, whichever periberri.yaml names.
        if (file.path === MANIFEST_FILE && scene && manifest.entryScene.endsWith(SCENE_FILE_SUFFIX) && manifest.entryScene !== scene.path) {
          return { ...file, content: setManifestYamlValue(file.content, ['entryScene'], scene.path) };
        }
        return file;
      }),
    }).then((res) => {
      if (cancelled) return;
      setCompiling(false);

      if (!res.ok) {
        const msg = res.error || translateStatic('runtime.compileFailed');
        setCompileError(msg);
        appendLog(studioStore, 'VM', 'error', msg);
        return;
      }

      if (res.entryScript) {
        setResolvedEntry(res.entryScript);
      }

      builtEditsRef.current = builtEdits;
      studioStore.previewUiLayers = builtLayers;
      shownEditsRef.current = null;
      setHas3dView(false);
      setShowsEntities(false);
      setOverview(false);
      studioStore.previewFps = null;
      studioStore.previewTick = 0;
      studioStore.previewWorld = null;
      studioStore.previewEntity = null;
      studioStore.previewUi = NO_PREVIEW_UI;
      studioStore.previewElements = null;
      studioStore.pickedElement = null;
      revokeBlobUrl();
      if (res.frameUrl) {
        setFrameSrc(res.frameUrl);
      } else if (res.html) {
        const blob = new Blob([res.html], { type: 'text/html;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        blobUrlRef.current = url;
        setFrameSrc(url);
      }
    });

    return () => {
      cancelled = true;
      void setNativeCursorLock(false);
    };
  }, [
    snap.project.id,
    snap.project.rootPath,
    snap.project.manifest.entryScript,
    snap.project.scene?.path,
    snap.hotReloadNonce,
    manualReloadNonce,
    revokeBlobUrl,
  ]);

  // Clean up Blob URL & any active native cursor lock on unmount
  useEffect(() => {
    return () => {
      revokeBlobUrl();
      void setNativeCursorLock(false);
    };
  }, [revokeBlobUrl]);

  // Listen to messages from the running project iframe (console logs, FPS/ticks, world state, cursor lock)
  useEffect(() => {
    const onMessage = (ev: MessageEvent) => {
      if (!iframeRef.current || ev.source !== iframeRef.current.contentWindow) {
        return;
      }
      const data = ev.data as Record<string, unknown> | null;
      if (!data || typeof data !== 'object') return;

      switch (data['type']) {
        case 'periberri:preview-ready': {
          if (typeof data['entryScript'] === 'string') {
            setResolvedEntry(data['entryScript']);
          }
          sendControlRef.current();
          shownEditsRef.current = builtEditsRef.current;
          sendLiveEdits();
          void sendUiLayers();
          break;
        }
        case 'periberri:preview-vocabulary': {
          studioStore.runtimeVocabulary = data['vocabulary'] as readonly RuntimeComponentMeta[];
          studioStore.runtimeProcedures = data['procedures'] as readonly string[];
          break;
        }
        case 'periberri:preview-stats': {
          studioStore.previewFps = Number(data['fps']) || 0;
          break;
        }
        case 'periberri:preview-progress': {
          studioStore.previewTick = Number(data['tick']) || 0;
          setHas3dView(data['has3dView'] === true);
          setShowsEntities(data['showsEntities'] === true);
          studioStore.previewWorld = data['world'] as PreviewWorldSnapshot;
          break;
        }
        case 'periberri:preview-entity': {
          studioStore.previewEntity = { path: String(data['path']), rows: data['rows'] as PreviewEntity['rows'] };
          break;
        }
        case 'periberri:preview-ui': {
          studioStore.previewUi = data['ui'] as PreviewUi;
          studioStore.previewElements = data['elements'] as PreviewElement[];
          break;
        }
        // The game has not all that an edited layer imports.
        case 'periberri:preview-stale': {
          setManualReloadNonce((n) => n + 1);
          break;
        }
        case 'periberri:preview-element': {
          const found = data['element'] as FoundElement | null;
          const element = found && locateElement(getProjectMetadata(studioStore), found);
          // An answer about an element that was deselected meanwhile.
          if (data['clicked'] !== true && studioStore.pickedElement?.id !== element?.id && studioStore.elementToFind === null) break;
          studioStore.elementToFind = null;
          studioStore.pickedElement = element;
          if (element) studioStore.selectedTreeIds = [findTreeIdOfElement(element)];
          break;
        }
        case 'periberri:preview-pick-end': {
          studioStore.picking = null;
          break;
        }
        case 'periberri:preview-entity-chosen': {
          studioStore.selectedTreeIds = [String(data['path'])];
          break;
        }
        case 'periberri:preview-log': {
          const rawLevel = String(data['level'] || 'info');
          const level =
            rawLevel === 'error'
              ? 'error'
              : rawLevel === 'warn'
                ? 'warning'
                : 'info';
          const message = String(data['message'] ?? '');
          if (message) {
            appendLog(studioStore, 'VM', level, message);
          }
          break;
        }
        case 'periberri:preview-error': {
          const error = data as unknown as RuntimeError;
          setRuntimeError(error);
          appendLog(studioStore, 'VM', 'error', error.stack);
          break;
        }
        case 'periberri:preview-cursor-lock': {
          const args = (data['args'] ?? {}) as Record<string, unknown>;
          const locked = Boolean(args['locked']);
          if (locked && iframeRef.current) {
            const rect = iframeRef.current.getBoundingClientRect();
            const cx = rect.left + rect.width * 0.5;
            const cy = rect.top + rect.height * 0.5;
            void setNativeCursorLock(true, cx, cy);
          } else {
            void setNativeCursorLock(false);
          }
          break;
        }
      }
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [sendLiveEdits, sendUiLayers]);

  // Forward Play / Pause, the tab, the selected entity and the preview language to the running project iframe
  useEffect(() => {
    if (snap.isPlaying) setOverview(false);
    else void setNativeCursorLock(false);
    sendControlRef.current();
  }, [snap.isPlaying, active, inspected, snap.activePreviewLocale]);

  // Code edited behind another tab reaches the game when the user comes back to it.
  useEffect(() => {
    if (active && builtSourcesRef.current !== readSources(studioStore.project)) setManualReloadNonce((n) => n + 1);
  }, [active]);

  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage({ type: 'periberri:studio-control', overview }, '*');
  }, [overview]);

  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage({ type: 'periberri:studio-control', pointedAt: snap.hoveredTreeId }, '*');
  }, [snap.hoveredTreeId]);

  const pickedId = snap.pickedElement ? snap.pickedElement.id : null;
  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'periberri:studio-control', picking: snap.picking, ...(!snap.pickedElement && { element: null }) },
      '*',
    );
  }, [snap.picking, pickedId, snap.pickedElement === null]);

  useEffect(() => {
    if (snap.elementToFind === null) return;
    iframeRef.current?.contentWindow?.postMessage({ type: 'periberri:studio-control', element: snap.elementToFind }, '*');
  }, [snap.elementToFind]);

  // Forward single-frame step requests when paused
  useEffect(() => {
    if (snap.stepFrameNonce === 0) return;
    iframeRef.current?.contentWindow?.postMessage(
      {
        type: 'periberri:studio-control',
        stepSingleFrame: true,
      },
      '*',
    );
  }, [snap.stepFrameNonce]);

  return (
    <div className="relative flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden bg-studio-subtle">
      <div className="relative flex-1 min-h-0 w-full overflow-hidden">
        {frameSrc && (
          <iframe
            ref={iframeRef}
            src={frameSrc}
            title={t('runtime.title', { project: snap.project.manifest.name })}
            allow="autoplay; pointer-lock; fullscreen; gamepad"
            className="block h-full w-full border-0 bg-transparent"
          />
        )}

        {compiling && (
          <div className="pointer-events-none absolute right-3 top-3 z-20 inline-flex items-center gap-1.5 rounded-md border border-studio-border bg-studio-elevated/92 px-2.5 py-1 text-xs font-medium text-studio-fg shadow-sm backdrop-blur-xs">
            <LoaderCircle className="size-3.5 animate-spin text-studio-accent" />
            <span>{t('runtime.building')}</span>
          </div>
        )}

        {compileError && (
          <div className="absolute inset-0 z-30 flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs">
            <div className="studio-popover flex max-w-lg flex-col gap-2.5 rounded-xl border border-studio-danger/40 bg-studio-elevated px-5 py-4 text-left">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-studio-danger">
                <TriangleAlert className="size-4 shrink-0" />
                <span>{t('runtime.buildFailed')}</span>
              </div>
              <pre className="max-h-56 overflow-auto rounded-md border border-studio-border bg-studio-subtle p-2.5 font-mono text-xs leading-relaxed text-studio-fg whitespace-pre-wrap">
                {compileError.replaceAll(ANSI_COLOR, '')}
              </pre>
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => setManualReloadNonce((n) => n + 1)}
                  className="inline-flex h-7 items-center gap-1.5 rounded-md bg-studio-primary px-3 text-xs font-medium text-studio-primary-fg hover:bg-studio-primary-hover transition-colors cursor-pointer"
                >
                  <RotateCcw className="size-3.5" />
                  {t('runtime.retry')}
                </button>
              </div>
            </div>
          </div>
        )}
        {runtimeError && !compileError && (
          <RuntimeErrorCard
            error={runtimeError}
            onDismiss={() => setRuntimeError(null)}
            onReload={() => setManualReloadNonce((n) => n + 1)}
          />
        )}
      </div>

      <div className="flex h-9 shrink-0 select-none items-center justify-between gap-3 border-t border-studio-border bg-studio-sidebar px-3 text-xs text-studio-secondary">
        <div className="flex min-w-0 items-center gap-3 overflow-hidden tabular-nums">
          {leadingSlot}
          <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-studio-fg">
            <span
              className={`size-1.5 shrink-0 rounded-full ${
                compileError
                  ? 'bg-studio-danger'
                  : compiling
                    ? 'bg-studio-warm animate-pulse'
                    : snap.isPlaying
                      ? 'bg-studio-success'
                      : 'bg-studio-muted'
              }`}
            />
            <span className="truncate">{resolvedEntry}</span>
          </span>
          {snap.isPlaying && snap.previewFps !== null && (
            <Tooltip title={t('runtime.fps')} description={t('runtime.fpsHint')}>
              <span className="shrink-0">{snap.previewFps} FPS</span>
            </Tooltip>
          )}
          {!compileError && (
            <Tooltip title={t('runtime.tick')} description={t('runtime.tickHint')}>
              <span className="shrink-0 text-studio-muted">Tick {snap.previewTick}</span>
            </Tooltip>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {snap.previewUi.theme.length > 0 && !overview && (
            <ViewportButton
              icon={<SquareMousePointer />}
              label={t('runtime.pickElement')}
              description={t('runtime.pickElementHint')}
              pressed={snap.picking === 'element'}
              onClick={() => {
                studioStore.picking = studioStore.picking === 'element' ? null : 'element';
                iframeRef.current?.focus();
              }}
            />
          )}
          {showsEntities && !overview && (
            <ViewportButton
              icon={<BoxSelect />}
              label={t('runtime.pickEntity')}
              description={t('runtime.pickEntityHint')}
              pressed={snap.picking === 'entity'}
              onClick={() => {
                studioStore.picking = studioStore.picking === 'entity' ? null : 'entity';
                iframeRef.current?.focus();
              }}
            />
          )}
          {!snap.isPlaying && has3dView && (
            <ViewportButton
              icon={<Drone />}
              label={t('runtime.overview')}
              description={t('runtime.overviewControls')}
              pressed={overview}
              onClick={() => {
                studioStore.picking = null;
                setOverview(!overview);
                iframeRef.current?.focus();
              }}
            />
          )}
          <ViewportButton
            icon={<RotateCcw />}
            label={t('common.reload')}
            description={t('runtime.rebuild')}
            onClick={() => setManualReloadNonce((n) => n + 1)}
          />
        </div>
      </div>
    </div>
  );
}

/** A button of the bar under the preview. The bar is often too narrow for words, so the tooltip has them. */
function ViewportButton({
  icon,
  label,
  description,
  pressed,
  onClick,
}: {
  icon: React.ReactNode;
  label: string;
  description: string;
  /** Absent for a button that does not stay on. */
  pressed?: boolean;
  onClick: () => void;
}) {
  return (
    <Tooltip title={label} description={description}>
      <IconButton size="xs" variant={pressed ? 'accent' : 'ghost'} label={label} title="" aria-pressed={pressed} onClick={onClick}>
        {icon}
      </IconButton>
    </Tooltip>
  );
}

/**
 * Shows an error of the running game over the preview's lower edge, so the game stays in view. The place in the
 * project's files opens in the Scripts tab at that line.
 */
function RuntimeErrorCard({
  error,
  onDismiss,
  onReload,
}: {
  error: RuntimeError;
  onDismiss: () => void;
  onReload: () => void;
}) {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const { location } = error;
  const canOpen = location !== null && location.file in snap.project.files;
  return (
    <div
      role="alert"
      className="studio-popover absolute inset-x-3 bottom-3 z-30 flex max-h-[60%] flex-col gap-2 rounded-xl border border-studio-danger/40 bg-studio-elevated px-4 py-3 text-left"
    >
      <div className="flex items-start gap-2">
        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-studio-danger" />
        <div className="min-w-0 flex-1">
          <div className="text-[13px] font-semibold text-studio-danger">{t('runtime.runtimeError')}</div>
          <div className="text-xs text-studio-fg [overflow-wrap:anywhere]">{error.message}</div>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t('runtime.dismissError')}
          title={t('runtime.dismissError')}
          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-studio-secondary transition-colors hover:bg-studio-subtle hover:text-studio-fg"
        >
          <X className="size-3.5" />
        </button>
      </div>
      <pre className="min-h-0 overflow-auto rounded-md border border-studio-border bg-studio-subtle p-2 font-mono text-[11px] leading-relaxed text-studio-secondary whitespace-pre-wrap">
        {error.stack}
      </pre>
      <div className="flex items-center justify-end gap-2">
        {canOpen && (
          <button
            type="button"
            onClick={() => openFileInScriptEditor(studioStore, location.file, location)}
            title={t('runtime.openLine')}
            className="mr-auto inline-flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-2 font-mono text-xs text-studio-accent-ink transition-colors hover:bg-studio-subtle"
          >
            <FileCode className="size-3.5 shrink-0" />
            <span className="truncate">
              {location.file}:{location.line}:{location.column}
            </span>
          </button>
        )}
        <button
          type="button"
          onClick={onReload}
          className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md bg-studio-primary px-3 text-xs font-medium text-studio-primary-fg transition-colors hover:bg-studio-primary-hover"
        >
          <RotateCcw className="size-3.5" />
          {t('common.reload')}
        </button>
      </div>
    </div>
  );
}

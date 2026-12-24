import {
  Flame,
  FlaskConical,
  FolderOpen,
  Palette,
  Pause,
  Play,
  RefreshCw,
  Save,
  Settings,
  SkipForward,
  TerminalSquare,
} from 'lucide-react';
import { Fragment, Suspense, lazy, useCallback, useEffect, useMemo, useState } from 'react';
import { useSnapshot } from 'valtio';
import periberriIconUrl from '../../src-tauri/icons/icon.png';
import { AutoSaveRing } from '../components/AutoSaveRing.tsx';
import { Button } from '../components/Button.tsx';
import { DesktopMenuBar, type MenuBarGroup } from '../components/DesktopMenuBar.tsx';
import { IconButton } from '../components/IconButton.tsx';
import { ResizablePane } from '../components/SplitViewContainer.tsx';
import { runTestsAndNotify } from '../components/TestStatusControls.tsx';
import { toast } from '../components/Toast.tsx';
import {
  isTauriEnvironment,
  launchNativePreview,
} from '../bridge/tauriBridge.ts';
import { BottomDockPane } from '../components/BottomDockPane.tsx';
import { InspectorPane } from '../components/InspectorPane.tsx';
import { KeptPane } from '../components/KeptPane.tsx';
import { LivePreviewCanvas } from '../components/LivePreviewCanvas.tsx';
import { SceneOutlinerPane } from '../components/SceneOutlinerPane.tsx';
import { addSceneEntity, redoSceneEdit, undoSceneEdit } from '../state/sceneEditing.ts';
import {
  appendLog,
  autoAssignPbtalkLineIds,
  describeSaveResult,
  listExamplePaths,
  openProjectFolder,
  reachedDisk,
  replaceLogMessage,
  runProjectBuild,
  saveAllDirtyFiles,
  studioStore,
} from '../state/studioStore.ts';
import type { StudioMode } from '../types/project.ts';
import { AssetsView } from './AssetsView.tsx';
import { BuildExportView } from './BuildExportView.tsx';
import { ProjectSettingsView } from './ProjectSettingsView.tsx';
import { LauncherView } from './LauncherView.tsx';
import { LeaveProjectDialog } from './LeaveProjectDialog.tsx';
import { ExternalChanges } from './ExternalChanges.tsx';
import { RecoveryOfferDialog } from './RecoveryOfferDialog.tsx';
import { LevelSketchView } from './LevelSketchView.tsx';
import { ProjectFileDrop } from './ProjectFileDrop.tsx';
import { ProjectPicker } from './ProjectPicker.tsx';
import { SettingsDialog } from './SettingsDialog.tsx';
import { useTranslation } from '../locales/index.ts';

const ScriptEditorView = lazy(() =>
  import('./ScriptEditorView.tsx').then((m) => ({
    default: m.ScriptEditorView,
  })),
);

/** The modes that have a tab. The level sketch is opened from the Scene menu. */
const TAB_MODES = ['workspace', 'script', 'assets', 'project', 'build'] as const satisfies readonly StudioMode[];

const FilePreviewPane = lazy(() =>
  import('../components/FilePreviewPane.tsx').then((m) => ({ default: m.FilePreviewPane })),
);

export interface MainWorkspaceProps {
  /** When embedded inside `@periberri/website`, fills parent container (`h-full`) instead of `h-screen`. */
  embedded?: boolean;
}

export function MainWorkspace({ embedded = false }: MainWorkspaceProps) {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const handleSaveAll = useCallback(async () => {
    const res = await saveAllDirtyFiles(studioStore);
    toast({
      variant: res.failed > 0 ? 'error' : res.conflicts > 0 ? 'warning' : res.memoryOnly > 0 ? 'info' : 'success',
      title: describeSaveResult(res),
      description:
        res.memoryOnly > 0
          ? t('workspace.editsInPreviewOnly')
          : studioStore.project.rootPath,
    });
  }, [t]);

  // Global Cmd/Ctrl+S atomic save handler (when not handled by LevelSketch snapshot)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 's' &&
        studioStore.activeMode !== 'level'
      ) {
        e.preventDefault();
        void handleSaveAll();
      }
      if ((e.metaKey || e.ctrlKey) && e.key === ',') {
        e.preventDefault();
        setSettingsOpen(true);
      }
      // Text fields and the code editor keep their own undo. The scene's history is for the Scene tab only.
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && studioStore.activeMode === 'workspace') {
        if (isTextEditingTarget(e.target)) return;
        e.preventDefault();
        if (e.shiftKey) redoSceneEdit(studioStore);
        else undoSceneEdit(studioStore);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleSaveAll]);

  const [isLaunchingNative, setIsLaunchingNative] = useState(false);
  const handleRunNative = async () => {
    setIsLaunchingNative(true);
    try {
      const { rootPath, manifest } = studioStore.project;
      const saved = await saveAllDirtyFiles(studioStore);
      if (!reachedDisk(saved)) {
        // The native build reads the project from disk, so it would run without these edits.
        toast({
          variant: 'error',
          title: t('workspace.runNativeFailed'),
          description: describeSaveResult(saved),
        });
        return;
      }
      appendLog(studioStore, 'Tauri', 'info', `Run Native: building ${rootPath}…`);
      let progressLogId: string | undefined;
      const res = await launchNativePreview(rootPath, manifest.name, studioStore.theme, ({ reached, total }) => {
        const message = `Run Native: compiling module ${reached} of ${total}…`;
        // One entry that changes, since the Console keeps only the newest ones.
        if (progressLogId) replaceLogMessage(studioStore, progressLogId, message);
        else progressLogId = appendLog(studioStore, 'Tauri', 'info', message);
      });
      const lines = [`Run Native: ${res.message}`, ...res.details.flatMap((d) => d.split('\n'))];
      // The Console lists the newest entry first, so reversing keeps the output readable top-down.
      for (const line of lines.toReversed()) {
        appendLog(studioStore, 'Tauri', res.launched ? 'info' : 'error', line);
      }
      toast({
        variant: res.launched ? 'info' : 'error',
        title: res.launched ? t('workspace.gameStarted') : t('workspace.runNativeFailed'),
        description:
          res.launched || res.details.length === 0
            ? res.message
            : t('workspace.fullOutputInConsole', { message: res.message }),
      });
    } finally {
      setIsLaunchingNative(false);
    }
  };

  const menus = useMemo<MenuBarGroup[]>(
    () => [
      {
        id: 'studio',
        label: 'PeriBerri Studio',
        iconUrl: periberriIconUrl,
        items: [
          {
            id: 'settings',
            label: t('settings.open'),
            shortcut: '⌘,',
            icon: <Settings className="size-3.5" />,
            onSelect: () => setSettingsOpen(true),
          },
        ],
      },
      {
        id: 'file',
        label: t('workspace.file'),
        items: [
          {
            id: 'launcher',
            label: t('workspace.projects'),
            icon: <FolderOpen className="size-3.5" />,
            onSelect: () => {
              studioStore.showLauncher = true;
            },
          },
          ...listExamplePaths(snap.examplesRoot).map((path) => ({
            id: `open-${path}`,
            label: t('workspace.openExample', { name: path.split('/').pop()! }),
            onSelect: () => {
              void openProjectFolder(studioStore, path).then((opened) => {
                // A closed question about unsaved edits also leaves the project as it was, with no error.
                if (opened || studioStore.openError === null) return;
                toast({
                  variant: 'error',
                  title: t('workspace.couldNotOpen'),
                  description: studioStore.openError ?? undefined,
                });
              });
            },
          })),
          { type: 'separator', id: 'sep-1' },
          {
            id: 'save-all',
            label: t('workspace.saveAll'),
            shortcut: '⌘S',
            icon: <Save className="size-3.5" />,
            onSelect: () => {
              void handleSaveAll();
            },
          },
        ],
      },
      {
        id: 'edit',
        label: t('workspace.edit'),
        items: [
          {
            id: 'undo',
            label: snap.sceneHistory.undo ? t('workspace.undoStep', { step: snap.sceneHistory.undo }) : t('workspace.undo'),
            shortcut: '⌘Z',
            disabled: snap.sceneHistory.undo === null,
            onSelect: () => {
              undoSceneEdit(studioStore);
            },
          },
          {
            id: 'redo',
            label: snap.sceneHistory.redo ? t('workspace.redoStep', { step: snap.sceneHistory.redo }) : t('workspace.redo'),
            shortcut: '⇧⌘Z',
            disabled: snap.sceneHistory.redo === null,
            onSelect: () => {
              redoSceneEdit(studioStore);
            },
          },
          { type: 'separator', id: 'sep-edit-history' },
          {
            id: 'auto-id',
            label: t('workspace.assignLineIds'),
            onSelect: () => {
              autoAssignPbtalkLineIds(studioStore, studioStore.activeScriptPath);
            },
          },
          {
            id: 'hot-reload',
            label: t('workspace.restartPreview'),
            onSelect: () => {
              studioStore.hotReloadNonce += 1;
            },
          },
        ],
      },
      {
        id: 'scene',
        label: t('workspace.scene'),
        items: [
          {
            id: 'add-entity',
            label: t('workspace.addEntity'),
            onSelect: () => {
              studioStore.activeMode = 'workspace';
              addSceneEntity(studioStore);
            },
          },
          {
            id: 'inspect-root',
            label: t('workspace.selectSceneRoot'),
            onSelect: () => {
              studioStore.activeMode = 'workspace';
              studioStore.selectedTreeIds = ['scene-root'];
            },
          },
          { type: 'separator', id: 'sep-scene-ui' },
          {
            id: 'edit-theme',
            label: t('workspace.editTheme'),
            icon: <Palette className="size-3.5" />,
            onSelect: () => {
              studioStore.activeMode = 'workspace';
              studioStore.pickedElement = null;
              studioStore.selectedTreeIds = ['group-ui'];
            },
          },
          {
            id: 'level-sketch',
            label: t('workspace.openLevelSketch'),
            checked: snap.activeMode === 'level',
            onSelect: () => {
              studioStore.activeMode = 'level';
            },
          },
        ],
      },
      {
        id: 'view',
        label: t('workspace.view'),
        items: [
          ...snap.project.manifest.locales.map((locale) => ({
            id: `locale-${locale}`,
            label: t('workspace.previewLocale', { locale: locale.toUpperCase() }),
            checked: snap.activePreviewLocale === locale,
            onSelect: () => {
              studioStore.activePreviewLocale = locale;
            },
          })),
        ],
      },
      {
        id: 'build',
        label: t('workspace.build'),
        items: [
          {
            id: 'build-now',
            label: t('workspace.packAssets'),
            icon: <Flame className="size-3.5" />,
            onSelect: () => {
              runProjectBuild(studioStore);
              studioStore.activeMode = 'assets';
            },
          },
          {
            id: 'run-tests',
            label: t('workspace.runTests'),
            icon: <FlaskConical className="size-3.5" />,
            disabled: snap.runningTests !== null,
            onSelect: () => {
              void runTestsAndNotify();
            },
          },
          {
            id: 'run-native',
            label: t('workspace.runNative'),
            disabled: isLaunchingNative,
            onSelect: () => {
              void handleRunNative();
            },
          },
          {
            id: 'release-view',
            label: t('workspace.openRelease'),
            onSelect: () => {
              studioStore.activeMode = 'build';
            },
          },
        ],
      },
    ],
    [
      handleSaveAll,
      isLaunchingNative,
      snap.activeMode,
      snap.activePreviewLocale,
      snap.examplesRoot,
      snap.project.manifest.locales,
      snap.runningTests,
      snap.sceneHistory,
      t,
    ],
  );

  const saveLabel =
    snap.dirtyFiles.length > 0
      ? t('workspace.unsaved', { count: snap.dirtyFiles.length })
      : snap.project.onDisk
        ? t('workspace.saved')
        : t('workspace.notOnDisk');

  return (
    <div
      className={`flex flex-col overflow-hidden bg-studio-canvas text-studio-fg ${
        embedded ? 'h-full w-full' : 'h-screen w-screen'
      }`}
    >
      {/* Top DesktopMenuBar with Transport Controls, Quiet Status & AutoSaveRing */}
      <DesktopMenuBar
        menus={snap.projectOpen ? menus : menus.filter((m) => m.id === 'studio' || m.id === 'file')}
        macTrafficLightsInset={
          !embedded &&
          isTauriEnvironment() &&
          typeof navigator !== 'undefined' &&
          /Mac/i.test(navigator.userAgent)
        }
        projectTitle={snap.projectOpen ? snap.project.manifest.name : undefined}
        onProjectTitleClick={() => {
          studioStore.showLauncher = true;
        }}
        transportSlot={
          snap.projectOpen && (
            <div className="flex items-center gap-0.5">
              <IconButton
                size="xs"
                variant={snap.isPlaying ? 'accent' : 'ghost'}
                label={snap.isPlaying ? t('workspace.pausePreview') : t('workspace.playPreview')}
                onClick={() => {
                  studioStore.isPlaying = !studioStore.isPlaying;
                }}
              >
                {snap.isPlaying ? <Pause /> : <Play />}
              </IconButton>
              <IconButton
                size="xs"
                variant="ghost"
                label={t('workspace.stepFrame')}
                onClick={() => {
                  studioStore.isPlaying = false;
                  studioStore.stepFrameNonce += 1;
                }}
              >
                <SkipForward />
              </IconButton>
              <IconButton
                size="xs"
                variant="ghost"
                label={t('workspace.restartPreview')}
                onClick={() => {
                  studioStore.hotReloadNonce += 1;
                }}
              >
                <RefreshCw />
              </IconButton>
              <div className="mx-0.5 h-3.5 w-px bg-studio-border" />
              <Button
                size="xs"
                variant="ghost"
                leftIcon={<TerminalSquare className="size-3 text-studio-secondary" />}
                loading={isLaunchingNative}
                onClick={() => void handleRunNative()}
              >
                {t('workspace.runNative')}
              </Button>
            </div>
          )
        }
        autoSaveSlot={
          snap.projectOpen && (
            <AutoSaveRing
              status={snap.autoSaveStatus}
              progress={snap.autoSaveProgress}
              label={saveLabel}
              tooltip={snap.dirtyFiles.length > 0 ? t('workspace.clickToSave', { status: saveLabel }) : saveLabel}
              onClick={() => void handleSaveAll()}
            />
          )
        }
      />

      {/* Mode Switcher Bar */}
      {snap.projectOpen && (
        <div
          data-tauri-drag-region={!embedded ? '' : undefined}
          className="flex h-9 shrink-0 items-center gap-1 border-b border-studio-border bg-studio-sidebar px-2 select-none"
        >
          {TAB_MODES.map((mode) => {
            const active = snap.activeMode === mode;
            return (
              <button
                key={mode}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  studioStore.activeMode = mode;
                }}
                className={`inline-flex h-7 items-center rounded-md px-2.5 text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-studio-accent-soft text-studio-accent-ink'
                    : 'text-studio-secondary hover:bg-studio-subtle hover:text-studio-fg'
                }`}
              >
                {t(`modes.${mode}`)}
              </button>
            );
          })}
        </div>
      )}

      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} />
      <ExternalChanges />

      <main className="relative flex-1 min-h-0 w-full overflow-hidden bg-studio-canvas">
        {!snap.projectOpen && (
          <div className="h-full overflow-y-auto">
            <div className="mx-auto max-w-4xl px-6 py-10">
              <ProjectPicker />
            </div>
          </div>
        )}
        {snap.projectOpen && (
          <Fragment key={snap.project.id}>
            <KeptPane active={snap.activeMode === 'workspace'}>
              <div className="flex h-full w-full min-h-0">
                {/* Left Pane: Scene Tree Outliner */}
                <ResizablePane
                  dir="right"
                  defaultSize={256}
                  minSize={220}
                  maxSize={400}
                >
                  <SceneOutlinerPane />
                </ResizablePane>

                {/* Center + Bottom Column */}
                <div className="flex flex-1 min-w-0 min-h-0 flex-col">
                  <div className="flex-1 min-h-0">
                    <LivePreviewCanvas />
                  </div>
                  <ResizablePane
                    dir="top"
                    defaultSize={204}
                    minSize={130}
                    maxSize={380}
                  >
                    <BottomDockPane />
                  </ResizablePane>
                </div>

                {/* Right Pane: Schema-Driven Inspector */}
                <ResizablePane
                  dir="left"
                  defaultSize={304}
                  minSize={248}
                  maxSize={900}
                  className="overflow-hidden"
                >
                  <InspectorPane />
                  {snap.previewedFile !== null && (
                    <Suspense>
                      <FilePreviewPane path={snap.previewedFile} />
                    </Suspense>
                  )}
                </ResizablePane>
              </div>
            </KeptPane>
            <KeptPane active={snap.activeMode === 'script'}>
              <Suspense
                fallback={
                  <div className="flex h-full w-full items-center justify-center bg-studio-canvas text-xs text-studio-muted">
                    {t('workspace.loadingEditor')}
                  </div>
                }
              >
                <ScriptEditorView />
              </Suspense>
            </KeptPane>
            <KeptPane active={snap.activeMode === 'level'}>
              <LevelSketchView />
            </KeptPane>
            <KeptPane active={snap.activeMode === 'assets'}>
              <AssetsView />
            </KeptPane>
            <KeptPane active={snap.activeMode === 'project'}>
              <ProjectSettingsView />
            </KeptPane>
            <KeptPane active={snap.activeMode === 'build'}>
              <BuildExportView />
            </KeptPane>
          </Fragment>
        )}
      </main>

      <LauncherView />
      <LeaveProjectDialog />
      {snap.projectOpen && <ProjectFileDrop />}
      <RecoveryOfferDialog />
    </div>
  );
}

/** Whether a key press goes to a place that keeps its own undo, such as a text field or the code editor. */
function isTextEditingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.matches('input:not([type="range"]), textarea') || target.closest('.monaco-editor') !== null;
}

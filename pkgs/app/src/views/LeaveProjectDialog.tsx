import { Button } from '../components/Button.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { PathList } from '../components/PathList.tsx';
import { useEffect } from 'react';
import { useSnapshot } from 'valtio';
import { holdWindowClose, isTauriEnvironment } from '../bridge/tauriBridge.ts';
import { mayLeaveProject, resolveLeavePrompt, studioStore, type StudioState } from '../state/studioStore.ts';
import { dropUnsavedCopy } from '../state/unsavedRecovery.ts';
import { useTranslation } from '../locales/index.ts';

/**
 * Asks before the window closes. When it may close, the copy of unsaved edits goes too: the edits were either saved
 * or discarded, and the window closes before the copy would follow on its own.
 */
async function mayCloseStudio(state: StudioState): Promise<boolean> {
  const { rootPath } = state.project;
  if (!(await mayLeaveProject(state, 'studio'))) return false;
  // A copy that cannot be dropped only offers the edits again later. It must not keep the window open.
  await dropUnsavedCopy(rootPath).catch(() => undefined);
  return true;
}

/**
 * Asks what to do with unsaved edits before another project replaces the open one or the window closes. While edits
 * are unsaved, the desktop app's window waits for that answer before it closes, and the browser asks before the page
 * reloads or closes.
 */
export function LeaveProjectDialog() {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const prompt = snap.leavePrompt;
  const hasUnsaved = snap.projectOpen && snap.dirtyFiles.length > 0;

  useEffect(() => {
    if (!hasUnsaved || !isTauriEnvironment()) return;
    let stopped = false;
    let stop: (() => Promise<void>) | null = null;
    void holdWindowClose(() => mayCloseStudio(studioStore)).then((release) => {
      stop = release;
      if (stopped) void release?.();
    });
    return () => {
      stopped = true;
      void stop?.();
    };
  }, [hasUnsaved]);

  useEffect(() => {
    if (!hasUnsaved) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasUnsaved]);

  return (
    <Dialog
      open={prompt !== null}
      onOpenChange={(open) => {
        if (!open) resolveLeavePrompt(studioStore, 'cancel');
      }}
      size="sm"
      title={t('leave.title', { project: prompt?.projectName ?? '' })}
      description={
        prompt?.memoryOnly
          ? t('leave.memoryOnly')
          : prompt?.leaving === 'studio'
            ? t('leave.studioCloses')
            : t('leave.projectReplaced')
      }
      footer={
        <>
          <Button
            variant="ghost"
            className="mr-auto -ml-2.5 text-studio-danger hover:text-studio-danger"
            onClick={() => resolveLeavePrompt(studioStore, 'discard')}
          >
            {t('common.discard')}
          </Button>
          <Button variant="ghost" onClick={() => resolveLeavePrompt(studioStore, 'cancel')}>
            {t('common.cancel')}
          </Button>
          {!prompt?.memoryOnly && (
            <Button variant="primary" onClick={() => resolveLeavePrompt(studioStore, 'save')}>
              {t('common.save')}
            </Button>
          )}
        </>
      }
    >
      <PathList paths={prompt?.files ?? []} />
    </Dialog>
  );
}

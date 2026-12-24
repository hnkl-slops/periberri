import { FileWarning } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { useSnapshot } from 'valtio';
import { watchProjectFolder } from '../bridge/tauriBridge.ts';
import { Button } from '../components/Button.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { toast } from '../components/Toast.tsx';
import { useTranslation } from '../locales/index.ts';
import { MANIFEST_FILE } from '@periberri/builder';
import { resolveExternalConflict, takeExternalChanges, type DiskProblems } from '../state/externalChanges.ts';
import { refreshProjectFolder } from '../state/projectFolder.ts';
import { appendLog, studioStore } from '../state/studioStore.ts';

/**
 * Takes over what other programs change in the open project while Studio runs. A strip names the files that also have
 * unsaved edits. Its dialog, which a save opens too, asks for each which version to go on with.
 */
export function ExternalChanges() {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const { externalConflicts: conflicts } = snap;
  const { rootPath } = snap.project;
  const [settling, setSettling] = useState(false);

  const showProblems = useCallback(
    (problems: DiskProblems) => {
      for (const description of problems) toast({ variant: 'warning', title: t('external.notTaken'), description });
    },
    [t],
  );
  const takeChanges = useCallback(() => {
    void takeExternalChanges(studioStore).then(showProblems);
    void refreshProjectFolder(studioStore);
  }, [showProblems]);

  useEffect(() => {
    if (!snap.projectOpen) return;
    let stopped = false;
    let stop: (() => void) | null = null;
    watchProjectFolder(rootPath, takeChanges).then(
      (stopWatching) => {
        stop = stopWatching;
        if (stopped) stop?.();
        // A file may have changed between the reading of the project and the start of the watch.
        else if (stop) takeChanges();
      },
      (err: unknown) => {
        if (!stopped) appendLog(studioStore, 'Studio', 'warning', `Changes made outside Studio will not show: ${String(err)}`);
      },
    );
    return () => {
      stopped = true;
      stop?.();
    };
  }, [snap.projectOpen, rootPath, takeChanges]);

  // Undo can take the last edit out of a file that waits for a choice. There is nothing to choose then.
  const hasSettledItself = conflicts.some(({ path }) => !snap.dirtyFiles.includes(path));
  useEffect(() => {
    if (hasSettledItself) takeChanges();
  }, [hasSettledItself, takeChanges]);

  const settle = async (path: string, choice: 'disk' | 'mine') => {
    setSettling(true);
    try {
      showProblems(await resolveExternalConflict(studioStore, path, choice));
    } catch (err) {
      showProblems([String(err)]);
    } finally {
      setSettling(false);
    }
  };

  return (
    <>
      {conflicts.length > 0 && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-studio-border bg-studio-subtle px-3 py-1.5 text-xs text-studio-fg"
        >
          <FileWarning className="size-3.5 shrink-0 text-studio-warm" />
          <span className="min-w-0 flex-1 truncate">
            {conflicts.length === 1
              ? t('external.oneConflict', { path: conflicts[0]!.path })
              : t('external.conflicts', { count: conflicts.length })}
          </span>
          <Button
            size="xs"
            variant="outline"
            onClick={() => {
              studioStore.askingAboutConflicts = true;
            }}
          >
            {t('external.choose')}
          </Button>
        </div>
      )}
      <Dialog
        open={snap.askingAboutConflicts && conflicts.length > 0}
        onOpenChange={(open) => {
          studioStore.askingAboutConflicts = open;
        }}
        size="xl"
        title={t('external.title')}
        description={t('external.description')}
      >
        <ul className="flex flex-col divide-y divide-studio-border">
          {conflicts.map(({ path, kind }) => (
            <li key={path} className="flex items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="font-mono text-studio-fg [overflow-wrap:anywhere]">{path}</div>
                <div className="mt-0.5 text-studio-secondary">
                  {t(kind === 'deleted' ? 'external.wasDeleted' : 'external.wasChanged')}
                </div>
              </div>
              {/* A project cannot stay open without its manifest. */}
              {!(kind === 'deleted' && path === MANIFEST_FILE) && (
                <Button size="sm" variant="outline" disabled={settling} onClick={() => void settle(path, 'disk')}>
                  {t(kind === 'deleted' ? 'external.acceptDeletion' : 'external.loadFromDisk')}
                </Button>
              )}
              <Button size="sm" variant="outline" disabled={settling} onClick={() => void settle(path, 'mine')}>
                {t('external.keepMine')}
              </Button>
            </li>
          ))}
        </ul>
      </Dialog>
    </>
  );
}

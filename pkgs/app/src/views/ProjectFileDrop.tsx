import { useEffect, useState } from 'react';
import { useSnapshot } from 'valtio';
import { listenToFileDrags } from '../bridge/tauriBridge.ts';
import { Button } from '../components/Button.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { PathList } from '../components/PathList.tsx';
import { toast } from '../components/Toast.tsx';
import { useTranslation } from '../locales/index.ts';
import { copyIntoProject } from '../state/copyIntoProject.ts';
import { refreshProjectFolder } from '../state/projectFolder.ts';
import { studioStore } from '../state/studioStore.ts';
import { useEventCallback } from '../utils/hooks.ts';

/** The project folder shown at a point of the page, by the `data-drop-folder` of the lists of files, or `null`. */
function findDropFolder(x: number, y: number): string | null {
  return document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-drop-folder]')?.dataset.dropFolder ?? null;
}

/** Marks everything that stands for `folder`, so that the user sees where the files would go. */
function markDropFolder(folder: string | null): void {
  for (const element of document.querySelectorAll<HTMLElement>('[data-drop-folder]')) {
    element.toggleAttribute('data-drop-active', element.dataset.dropFolder === folder);
  }
}

interface FileDrop {
  sources: string[];
  folder: string;
}

/**
 * Copies files dropped on a list of the project's files into the folder they were dropped on, and asks before it
 * replaces any. It also keeps those lists up to date with the folder, as when the user comes back from another program.
 */
export function ProjectFileDrop() {
  const t = useTranslation();
  const { rootPath } = useSnapshot(studioStore).project;
  const [asking, setAsking] = useState<(FileDrop & { existing: string[] }) | null>(null);

  useEffect(() => {
    const refresh = () => void refreshProjectFolder(studioStore);
    refresh();
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, [rootPath]);

  const copy = useEventCallback(async (drop: FileDrop, replace: boolean) => {
    const result = await copyIntoProject(studioStore, drop.sources, drop.folder, replace);
    if (result.kind === 'exists') {
      setAsking({ ...drop, existing: result.paths });
    } else if (result.kind === 'refused') {
      toast({ variant: 'warning', title: t('files.notCopied'), description: result.reason });
    } else {
      const folder = drop.folder || studioStore.project.manifest.name;
      toast({ variant: 'success', title: t('files.copied', { count: result.paths.length, folder }) });
    }
  });

  useEffect(() => {
    let isStopped = false;
    let stop: (() => void) | null = null;
    void listenToFileDrags((event) => {
      const folder = event.kind === 'leave' ? null : findDropFolder(event.x, event.y);
      markDropFolder(event.kind === 'over' ? folder : null);
      if (event.kind === 'drop' && folder !== null) void copy({ sources: event.paths, folder }, false);
    }).then((stopListening) => {
      stop = stopListening;
      if (isStopped) stop?.();
    });
    return () => {
      isStopped = true;
      stop?.();
    };
  }, [copy]);

  return (
    <Dialog
      open={asking !== null}
      onOpenChange={(open) => {
        if (!open) setAsking(null);
      }}
      size="sm"
      title={t('files.replaceTitle')}
      description={t('files.replaceHint')}
      footer={
        <>
          <Button variant="ghost" onClick={() => setAsking(null)}>
            {t('common.cancel')}
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              if (!asking) return;
              setAsking(null);
              void copy(asking, true);
            }}
          >
            {t('files.replace')}
          </Button>
        </>
      }
    >
      <PathList paths={asking?.existing ?? []} />
    </Dialog>
  );
}

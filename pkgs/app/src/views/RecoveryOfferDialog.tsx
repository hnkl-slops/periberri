import { Button } from '../components/Button.tsx';
import { Dialog } from '../components/Dialog.tsx';
import { PathList } from '../components/PathList.tsx';
import { useEffect, useState } from 'react';
import { useSnapshot } from 'valtio';
import type { ProjectEntry } from '../data/studioProject.ts';
import { studioStore } from '../state/studioStore.ts';
import {
  changedFiles,
  dropUnsavedCopy,
  readUnsavedCopy,
  restoreUnsavedFiles,
  watchUnsavedEdits,
} from '../state/unsavedRecovery.ts';
import { useTranslation } from '../locales/index.ts';

interface Offer {
  rootPath: string;
  savedAt: number;
  files: ProjectEntry[];
}

/**
 * Keeps a copy of unsaved edits while Studio runs. When a project opens with edits that were never saved, as after
 * a crash, it offers them back.
 */
export function RecoveryOfferDialog() {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const [offer, setOffer] = useState<Offer | null>(null);

  useEffect(() => watchUnsavedEdits(studioStore), []);

  useEffect(() => {
    if (!snap.projectOpen || snap.project.rootPath === '') return;
    const rootPath = snap.project.rootPath;
    let cancelled = false;
    void readUnsavedCopy(rootPath).then((copy) => {
      if (cancelled || !copy) return;
      const files = changedFiles(studioStore, copy);
      if (files.length > 0) setOffer({ rootPath, savedAt: copy.savedAt, files });
    });
    return () => {
      cancelled = true;
    };
  }, [snap.projectOpen, snap.project.id, snap.project.rootPath]);

  const discard = () => {
    if (offer) void dropUnsavedCopy(offer.rootPath);
    setOffer(null);
  };

  return (
    <Dialog
      open={offer !== null}
      onOpenChange={() => {}}
      // The next edit overwrites the copy, so the offer waits for an answer instead of closing on its own.
      closeOnBackdropClick={false}
      closeOnEscape={false}
      size="sm"
      title={t('recovery.title')}
      description={
        offer
          ? t('recovery.description', { date: new Date(offer.savedAt).toLocaleString() })
          : undefined
      }
      footer={
        <>
          <Button
            variant="ghost"
            className="mr-auto -ml-2.5 text-studio-danger hover:text-studio-danger"
            onClick={discard}
          >
            {t('common.discard')}
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              if (offer) restoreUnsavedFiles(studioStore, offer.files);
              setOffer(null);
            }}
          >
            {t('recovery.restore')}
          </Button>
        </>
      }
    >
      <PathList paths={offer?.files.map((entry) => entry.path) ?? []} />
    </Dialog>
  );
}

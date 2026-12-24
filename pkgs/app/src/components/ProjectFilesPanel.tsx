import { MANIFEST_FILE } from '@periberri/builder';
import { FilePlus } from 'lucide-react';
import { useState } from 'react';
import { useSnapshot } from 'valtio';
import { isTauriEnvironment } from '../bridge/tauriBridge.ts';
import { Button } from './Button.tsx';
import { Dialog } from './Dialog.tsx';
import { IconButton } from './IconButton.tsx';
import { PanelHeader } from './Panel.tsx';
import { toast } from './Toast.tsx';
import { createProjectFile, deleteProjectEntry, filesToDelete, refuseNewFile, renameProjectEntry } from '../state/projectFiles.ts';
import { refreshProjectFolder } from '../state/projectFolder.ts';
import { showScriptFile, studioStore } from '../state/studioStore.ts';
import { PathList } from './PathList.tsx';
import { ProjectFileTree } from './ProjectFileTree.tsx';
import { useTreeFiles } from './useTreeFiles.ts';
import { useTranslation } from '../locales/index.ts';

/** The Scripts tab's list of files, where files are opened, made, renamed and deleted. */
export function ProjectFilesPanel() {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const files = useTreeFiles();
  const [isCreating, setIsCreating] = useState(false);
  const [deleting, setDeleting] = useState<{ path: string; isFolder: boolean } | null>(null);

  /** Tells why a file on disk could not be changed, and shows what the folder holds now. */
  const finishChange = (title: string, reason: string | null) => {
    if (reason) toast({ variant: 'warning', title, description: reason });
    void refreshProjectFolder(studioStore);
  };
  const deletedPaths = deleting ? filesToDelete(studioStore, deleting.path, deleting.isFolder) : [];

  return (
    <>
      <PanelHeader
        title={t('files.title')}
        actions={
          <IconButton size="xs" label={t('files.newFile')} onClick={() => setIsCreating(true)}>
            <FilePlus />
          </IconButton>
        }
      />

      <div className="min-h-0 flex-1 overflow-y-auto py-1" data-drop-folder="">
        <ProjectFileTree
          key={snap.project.id}
          aria-label={t('files.tree')}
          files={files}
          dirtyFiles={snap.dirtyFiles}
          selectedPath={snap.activeScriptPath}
          fixedPaths={[MANIFEST_FILE]}
          canChangeOtherFiles={isTauriEnvironment()}
          onSelectFile={(path) => {
            showScriptFile(studioStore, path);
          }}
          isCreating={isCreating}
          onCreateStart={() => setIsCreating(true)}
          onCreateEnd={(path) => {
            setIsCreating(false);
            if (path !== null) createProjectFile(studioStore, path);
          }}
          refuseNewFile={(path) => refuseNewFile(studioStore, path)}
          onRename={(path, isFolder, newName) => {
            void renameProjectEntry(studioStore, path, newName, isFolder).then((reason) =>
              finishChange(t('files.notRenamed'), reason),
            );
          }}
          onDelete={(path, isFolder) => setDeleting({ path, isFolder })}
        />
      </div>

      <Dialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        size="sm"
        title={t('files.deleteTitle', { path: deleting?.path ?? '' })}
        description={
          deleting?.isFolder
            ? t('files.deleteFolder')
            : t('files.deleteFile')
        }
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (!deleting) return;
                setDeleting(null);
                void deleteProjectEntry(studioStore, deleting.path, deleting.isFolder).then((reason) =>
                  finishChange(t('files.notDeleted'), reason),
                );
              }}
            >
              {t('common.delete')}
            </Button>
          </>
        }
      >
        {deleting?.isFolder && <PathList paths={deletedPaths} />}
      </Dialog>
    </>
  );
}

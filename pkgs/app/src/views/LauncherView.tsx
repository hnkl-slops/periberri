import { useSnapshot } from 'valtio';
import { Dialog } from '../components/Dialog.tsx';
import { studioStore } from '../state/studioStore.ts';
import { ProjectPicker } from './ProjectPicker.tsx';
import { useTranslation } from '../locales/index.ts';

/** Project picker shown over the workspace while a project is already open. */
export function LauncherView() {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);

  return (
    <Dialog
      open={snap.showLauncher && snap.projectOpen}
      onOpenChange={(open) => {
        studioStore.showLauncher = open;
      }}
      size="xl"
      title={t('picker.projects')}
    >
      <ProjectPicker />
    </Dialog>
  );
}

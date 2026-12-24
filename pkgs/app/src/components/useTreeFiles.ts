import { useMemo } from 'react';
import { useSnapshot } from 'valtio';
import { listOtherFiles, projectFolder } from '../state/projectFolder.ts';
import { studioStore } from '../state/studioStore.ts';
import type { ProjectFileItemView } from './ProjectFileTree.tsx';

/** The files that lists of the open project's files show: those Studio edits as text, then the others in its folder. */
export function useTreeFiles(): readonly ProjectFileItemView[] {
  const { project } = useSnapshot(studioStore);
  const folder = useSnapshot(projectFolder);
  return useMemo(
    () => [...Object.values(project.files), ...listOtherFiles(project, folder.files).map((path) => ({ path, kind: 'other' as const }))],
    [project, folder.files],
  );
}

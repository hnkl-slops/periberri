/** What the open project's folder holds, for the files that Studio shows but does not edit, such as pictures and sounds. */

import { proxy } from 'valtio';
import { listProjectFiles } from '../bridge/tauriBridge.ts';
import type { StudioState } from './studioStore.ts';

export const projectFolder = proxy<{ rootPath: string; files: readonly string[] }>({ rootPath: '', files: [] });

/** The files among `folderFiles` that Studio does not hold as text, as a scene or as a level sketch. */
export function listOtherFiles(
  { files, scene, levelSketch }: { readonly files: object; readonly scene: { readonly path: string } | null; readonly levelSketch: { readonly path: string } | null },
  folderFiles: readonly string[],
): string[] {
  return folderFiles.filter((path) => !(path in files) && path !== scene?.path && path !== levelSketch?.path);
}

/** Reads again which files the folder of the open project holds. */
export async function refreshProjectFolder(state: StudioState): Promise<void> {
  const { rootPath } = state.project;
  if (projectFolder.rootPath !== rootPath) Object.assign(projectFolder, { rootPath, files: [] });
  const files = await listProjectFiles(rootPath);
  if (projectFolder.rootPath === rootPath) projectFolder.files = files;
}

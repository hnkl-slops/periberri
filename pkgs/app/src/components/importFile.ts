import { chooseFile } from '../bridge/tauriBridge.ts';
import { translateStatic } from '../locales/index.ts';
import { copyIntoProject } from '../state/copyIntoProject.ts';
import { takeExternalChanges } from '../state/externalChanges.ts';
import { studioStore } from '../state/studioStore.ts';
import { toast } from './Toast.tsx';

/**
 * Asks for a file that ends with one of `formats` and copies it into `folder` of the open project. Returns its path
 * there, or null when nothing was copied. Only the desktop app can do it.
 */
export async function importFile(formats: readonly string[], folder: string): Promise<string | null> {
  const source = await chooseFile(formats);
  if (source === null) return null;
  const result = await copyIntoProject(studioStore, [source], folder, false);
  if (result.kind !== 'copied') {
    const description = result.kind === 'refused' ? result.reason : translateStatic('fileRefusal.exists', { path: result.paths[0]! });
    toast({ variant: 'warning', title: translateStatic('files.notCopied'), description });
    return null;
  }
  // Restarts the preview with the new file, since the running game does not have it.
  await takeExternalChanges(studioStore);
  return result.paths[0]!;
}

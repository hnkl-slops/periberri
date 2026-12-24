/** Reads and watches a project folder for the Studio in a browser, as the desktop backend does for the desktop app. */

import fs from 'node:fs';
import path from 'node:path';
import { isAssetPath } from '../../builder/src/projectLayout.ts';
import type { ProjectDiskState } from '../src/bridge/tauriBridge.ts';
import { isSkippedFolder, readProjectText } from '../src/data/projectFileRules.ts';

/** How long the files must stay unchanged before a change is told, so that a checkout is told once. */
const QUIET_MS = 250;
/** The longest a change waits while other files keep changing. */
const MAX_WAIT_MS = 2000;

/** Reads the text files of a project and the stamps of its assets. */
export function readProjectDisk(projectDir: string): ProjectDiskState {
  const state: ProjectDiskState = { files: [], unreadable: [], assets: {} };
  const visit = (folder: string) => {
    for (const entry of fs.readdirSync(path.join(projectDir, folder), { withFileTypes: true })) {
      const file = folder === '' ? entry.name : `${folder}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!isSkippedFolder(entry.name)) visit(file);
        continue;
      }
      const stat = entry.isFile() ? fs.statSync(path.join(projectDir, file), { throwIfNoEntry: false }) : undefined;
      if (!stat) continue;
      if (isAssetPath(file) && !entry.name.startsWith('.')) state.assets[file] = `${stat.size}:${stat.mtimeMs}`;
      try {
        const content = readProjectText(entry.name, stat.size, () => fs.readFileSync(path.join(projectDir, file)));
        if (content !== null) state.files.push({ path: file, content });
      } catch {
        state.unreadable.push(file);
      }
    }
  };
  visit('');
  return state;
}

/**
 * Calls `onChange` once for each burst of changes to what Studio reads from `projectDir`. Returns the function that
 * stops watching.
 */
export function watchProjectDisk(projectDir: string, onChange: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let tellBy = 0;
  const watcher = fs.watch(projectDir, { recursive: true }, (_event, file) => {
    if (file?.split(path.sep).some(isSkippedFolder)) return;
    const now = Date.now();
    if (timer === undefined) tellBy = now + MAX_WAIT_MS;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      onChange();
    }, Math.min(QUIET_MS, Math.max(0, tellBy - now)));
  });
  // A deleted project ends the watch. Without a listener the error would end the server.
  watcher.on('error', () => watcher.close());
  return () => {
    clearTimeout(timer);
    watcher.close();
  };
}

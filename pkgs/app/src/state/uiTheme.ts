/**
 * Edits the theme file of the project, which restyles the GUI of the game over whatever its code says. The running game tells which
 * values it uses and what they are now, so this keeps only what the file sets.
 */

import { parseYaml, setYamlValue, THEME_FILE } from '@periberri/builder';
import { isRecord } from '../data/isRecord.ts';
import { addProjectTextFile } from './projectFiles.ts';
import { appendLog, updateTextFile, type StudioState } from './studioStore.ts';


/** The contents of the theme file as JSON, or `null` while its text is not a YAML mapping. */
export function readThemeJson(text: string): string | null {
  try {
    const theme = parseYaml(text) ?? {};
    return isRecord(theme) ? JSON.stringify(theme) : null;
  } catch {
    return null;
  }
}

/** What the file sets at `path`, or `undefined` when it leaves that to the code of the game. */
export function getThemeValue(text: string | undefined, path: readonly string[]): unknown {
  const json = readThemeJson(text ?? '');
  let at: unknown = json === null ? undefined : JSON.parse(json);
  for (const key of path) at = isRecord(at) ? at[key] : undefined;
  return at;
}

/** Sets a value of the theme, making the file when there is none. `undefined` gives it back to the code of the game. */
export function setThemeValue(state: StudioState, path: readonly string[], value: unknown): void {
  const text = state.project.files[THEME_FILE]?.content ?? '';
  if (readThemeJson(text) === null) {
    appendLog(state, 'Studio', 'error', `${THEME_FILE} has a syntax error. Fix it before changing the theme.`);
    return;
  }
  const changed = setYamlValue(text, path, value);
  if (THEME_FILE in state.project.files) updateTextFile(state, THEME_FILE, changed);
  else addProjectTextFile(state, THEME_FILE, changed);
}

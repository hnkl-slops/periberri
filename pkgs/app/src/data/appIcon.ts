import type { ProjectAsset, ProjectIcons } from '../bridge/tauriBridge.ts';

/** The value of `bundle.icon` in `periberri.yaml` that leaves the icon to PeriBerri. */
export const NO_APP_ICON = '';

/** What to tell the user about the icon of the app. */
export type AppIconNotice = 'unreadable' | 'missing' | 'noCandidates';

/**
 * The paths to choose the icon of the app from. `NO_APP_ICON` comes first. A `current` that is not among `files` comes
 * next, so that the choice never hides what the project names.
 */
export function listAppIconPaths(files: readonly ProjectAsset[], current: string): string[] {
  return [...new Set([NO_APP_ICON, ...(files.some((file) => file.path === current) ? [] : [current]), ...files.map((file) => file.path)])];
}

/** What is wrong with `current` and the files to choose from. `icons` is `undefined` until they were listed. */
export function findAppIconNotices(icons: ProjectIcons | null | undefined, current: string): AppIconNotice[] {
  if (icons === undefined) return [];
  if (icons === null) return ['unreadable'];
  const notices: AppIconNotice[] = [];
  // The list can still be the one for the icon that was set before.
  if (icons.missingPath !== null && icons.missingPath === current) notices.push('missing');
  if (icons.files.length === 0) notices.push('noCandidates');
  return notices;
}

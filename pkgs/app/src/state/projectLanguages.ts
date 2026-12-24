/** The languages of the open project: which it has, which is the default, and how much of each is translated. */

import { defaultLocaleFile, localeFilesOf } from '@periberri/builder';
import { addProjectTextFile } from './projectFiles.ts';
import { extractProjectDialogueLines, readTranslations, runProjectBuild, setManifestValue, type StudioState } from './studioStore.ts';

/** Adds a language with an empty file for its translations, unless it has files from before. */
export function addProjectLanguage(state: StudioState, locale: string): void {
  const { locales } = state.project.manifest;
  if (locales.includes(locale)) return;
  setManifestValue(state, ['locales'], [...locales, locale]);
  const paths = Object.keys(state.project.files);
  if (localeFilesOf(paths, locale).length === 0) addProjectTextFile(state, defaultLocaleFile(paths, locale), '');
  runProjectBuild(state);
}

/** Leaves a language out of the game. The files with its translations stay, for when it is added again. */
export function removeProjectLanguage(state: StudioState, locale: string): void {
  const { locales, defaultLocale } = state.project.manifest;
  if (locale === defaultLocale) return;
  setManifestValue(state, ['locales'], locales.filter((other) => other !== locale));
  if (state.activePreviewLocale === locale) state.activePreviewLocale = defaultLocale;
  runProjectBuild(state);
}

export function setDefaultLanguage(state: StudioState, locale: string): void {
  setManifestValue(state, ['defaultLocale'], locale);
  runProjectBuild(state);
}

/** How many of the texts of the project each of its languages has a translation for. */
export function countTranslations(state: StudioState): { total: number; translated: Map<string, number> } {
  const { files, manifest } = state.project;
  const texts = new Set([
    ...extractProjectDialogueLines(state).map(({ id }) => id),
    ...readTranslations(files, manifest.defaultLocale).keys(),
  ]);
  const count = (locale: string) => {
    const own = readTranslations(files, locale);
    return [...texts].filter((id) => own.get(id)?.trim()).length;
  };
  return { total: texts.size, translated: new Map(manifest.locales.map((locale) => [locale, count(locale)])) };
}

import { useCallback } from 'react';
import { useSnapshot } from 'valtio';
import { studioStore } from '../state/studioStore.ts';
import { translateText, type TranslationKeys, type TranslationParams } from '../utils/i18n.ts';
import { en } from './en.ts';
import { ja } from './ja.ts';

export type LocalizeKeys = TranslationKeys<typeof en>;

const TEXTS = { en, ja };

/** Returns the function that gives a text of the screen in the language the user chose. */
export function useTranslation(): (key: LocalizeKeys, params?: TranslationParams) => string {
  const { language } = useSnapshot(studioStore);
  return useCallback((key, params) => translateText(TEXTS[language], key, params), [language]);
}

/** Gives a text outside of React, in the language chosen at the time of the call. */
export function translateStatic(key: LocalizeKeys, params?: TranslationParams): string {
  return translateText(TEXTS[studioStore.language], key, params);
}

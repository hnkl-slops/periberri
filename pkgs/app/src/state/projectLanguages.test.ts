import { expect, it } from 'vitest';
import { createProjectFromTemplate } from '../data/projectTemplates.ts';
import { LANGUAGE_TAGS } from '../data/languageTags.ts';
import { addProjectLanguage, countTranslations, removeProjectLanguage } from './projectLanguages.ts';
import { createStudioStore, loadProjectIntoStore } from './studioStore.ts';

const FRENCH = 'content/main/locales/fr.ftl';

function openedStore() {
  const store = createStudioStore();
  loadProjectIntoStore(store, createProjectFromTemplate('novel-adv', 'Languages'));
  return store;
}

it('adds a language with a file for its translations, and packs it', () => {
  const store = openedStore();
  addProjectLanguage(store, 'fr');
  expect(store.project.manifest.locales).toEqual(['ja', 'en', 'fr']);
  expect(store.project.files[FRENCH]).toMatchObject({ kind: 'ftl', content: '' });
  expect(store.dirtyFiles).toEqual(expect.arrayContaining(['periberri.yaml', FRENCH]));
  expect(Object.keys(store.buildOutput!.localePaks)).toContain('fr');
  // The three titles of the scenes have no English in the template.
  expect(countTranslations(store)).toEqual({ total: 8, translated: new Map([['ja', 5], ['en', 5], ['fr', 0]]) });
});

it('keeps the translations of a language that is taken out, but not the default language out', () => {
  const store = openedStore();
  store.activePreviewLocale = 'en';
  removeProjectLanguage(store, 'en');
  removeProjectLanguage(store, 'ja');
  expect(store.project.manifest.locales).toEqual(['ja']);
  expect(store.activePreviewLocale).toBe('ja');
  expect(store.project.files['content/main/locales/en.ftl']).toBeDefined();
});

it('offers only tags that name a language', () => {
  const names = new Intl.DisplayNames(['en'], { type: 'language' });
  for (const tag of LANGUAGE_TAGS) expect(names.of(tag)).not.toBe(tag);
});

import { Trash2 } from 'lucide-react';
import { useMemo } from 'react';
import { useSnapshot } from 'valtio';
import { LANGUAGE_TAGS } from '../data/languageTags.ts';
import { useTranslation } from '../locales/index.ts';
import {
  addProjectLanguage,
  countTranslations,
  removeProjectLanguage,
  setDefaultLanguage,
} from '../state/projectLanguages.ts';
import { studioStore } from '../state/studioStore.ts';
import { IconButton } from './IconButton.tsx';
import { SearchSelect } from './SearchSelect.tsx';

/** Lists the languages of the project, and adds and removes them. */
export function LanguageList() {
  const t = useTranslation();
  const { language, project } = useSnapshot(studioStore);
  const { locales, defaultLocale } = project.manifest;
  const { total, translated } = useMemo(() => countTranslations(studioStore), [project.files, project.manifest]);
  const names = useMemo(() => new Intl.DisplayNames([language], { type: 'language' }), [language]);
  const nameOf = (locale: string) => {
    try {
      return names.of(locale) ?? locale;
    } catch {
      // periberri.yaml can hold any text.
      return locale;
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col">
        {locales.map((locale) => (
          <li key={locale} className="flex h-9 items-center gap-3 border-b border-studio-border text-xs last:border-b-0">
            <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
              <input
                type="radio"
                name="default-language"
                className="accent-studio-accent-ink"
                checked={locale === defaultLocale}
                onChange={() => setDefaultLanguage(studioStore, locale)}
              />
              <span className="truncate text-studio-fg">{nameOf(locale)}</span>
              <span className="shrink-0 font-mono text-studio-muted">{locale}</span>
              {locale === defaultLocale && <span className="shrink-0 text-studio-accent-ink">{t('languages.default')}</span>}
            </label>
            {locale !== defaultLocale && (
              <>
                <span className="shrink-0 tabular-nums text-studio-secondary">
                  {t('languages.translated', { count: translated.get(locale) ?? 0, total })}
                </span>
                <IconButton
                  size="xs"
                  label={t('languages.remove', { name: nameOf(locale) })}
                  onClick={() => removeProjectLanguage(studioStore, locale)}
                >
                  <Trash2 />
                </IconButton>
              </>
            )}
          </li>
        ))}
      </ul>
      <SearchSelect
        className="max-w-72"
        aria-label={t('languages.add')}
        placeholder={t('languages.add')}
        value=""
        options={LANGUAGE_TAGS.filter((tag) => !locales.includes(tag))
          .map((tag) => ({ value: tag, label: `${nameOf(tag)} (${tag})` }))
          .toSorted((a, b) => a.label.localeCompare(b.label, language))}
        onChange={(tag) => addProjectLanguage(studioStore, tag)}
      />
    </div>
  );
}

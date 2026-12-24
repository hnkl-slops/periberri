import { FONT_FILE_FORMATS, FONT_FOLDER } from '@periberri/builder';
import { ArrowUp, FilePlus, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { isTauriEnvironment } from '../bridge/tauriBridge.ts';
import {
  addToFontList,
  COMMON_FAMILIES,
  formatFontList,
  GENERIC_FAMILIES,
  isGenericFamily,
  parseFontList,
} from '../data/fontFamilies.ts';
import { useTranslation, type LocalizeKeys } from '../locales/index.ts';
import { studioStore } from '../state/studioStore.ts';
import { hasFont, listInstalledFonts } from '../utils/installedFonts.ts';
import { IconButton } from './IconButton.tsx';
import { importFile } from './importFile.ts';
import { loadProjectFonts } from './projectFonts.ts';
import { SearchSelect } from './SearchSelect.tsx';

/**
 * Chooses the fonts of a text, from the files of the project and by the name of what a machine has. The first one that is
 * there is used. `value` is a CSS `font-family` list.
 */
export function FontField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const t = useTranslation();
  const { rootPath } = studioStore.project;
  const [installed, setInstalled] = useState<readonly string[]>([]);
  const [ofProject, setOfProject] = useState<ReadonlyMap<string, string>>(new Map());
  const [openCount, setOpenCount] = useState(0);

  // Files come and go while Studio runs, so every opening lists them anew.
  useEffect(() => {
    let isStale = false;
    void loadProjectFonts(rootPath).then((fonts) => {
      if (!isStale) setOfProject(fonts);
    });
    return () => {
      isStale = true;
    };
  }, [rootPath, openCount]);

  const families = parseFontList(value);
  const setFamilies = (next: readonly string[]) => onChange(formatFontList(next));
  const nameOf = (family: string) => (isGenericFamily(family) ? t(`fontField.generic.${family}` as LocalizeKeys) : family);
  const bundled = [...new Set(ofProject.values())].sort((a, b) => a.localeCompare(b));
  /** Where the font comes from, since only those of the project are shipped with the game. */
  const sourceOf = (family: string): string => {
    if (bundled.includes(family)) return t('fontField.bundled');
    return isGenericFamily(family) || hasFont(family) ? t('fontField.system') : t('fontField.missing');
  };
  const named = [...new Set([...COMMON_FAMILIES, ...installed])].filter((family) => !bundled.includes(family)).sort((a, b) => a.localeCompare(b));
  const add = (family: string) => {
    if (!families.includes(family)) setFamilies(addToFontList(families, family));
  };
  const importAndAdd = async () => {
    const path = await importFile(FONT_FILE_FORMATS, FONT_FOLDER);
    if (path === null) return;
    const fonts = await loadProjectFonts(rootPath);
    setOfProject(fonts);
    const family = fonts.get(path);
    if (family !== undefined) add(family);
  };

  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-studio-secondary">{label}</span>
      {families.length > 0 && (
        <ol aria-label={label} className="flex flex-col rounded-md border border-studio-border">
          {families.map((family, index) => (
            <li key={family} className="flex items-center gap-0.5 border-b border-studio-border py-0.5 pr-0.5 pl-2 last:border-b-0">
              <span
                className="min-w-0 flex-1 truncate text-sm text-studio-fg"
                title={family}
                style={{ fontFamily: formatFontList([family]) }}
              >
                {nameOf(family)}
              </span>
              <span className="shrink-0 text-[11px] text-studio-muted">{sourceOf(family)}</span>
              <IconButton
                size="xs"
                label={t('fontField.moveUp', { name: nameOf(family) })}
                disabled={index === 0}
                onClick={() => setFamilies(families.with(index - 1, family).with(index, families[index - 1]!))}
              >
                <ArrowUp />
              </IconButton>
              <IconButton
                size="xs"
                label={t('pickList.remove', { name: nameOf(family) })}
                onClick={() => setFamilies(families.filter((other) => other !== family))}
              >
                <X />
              </IconButton>
            </li>
          ))}
        </ol>
      )}
      <div className="flex items-center gap-1">
        <SearchSelect
          size="xs"
          className="min-w-0 flex-1"
          aria-label={t('pickList.add', { list: label })}
          placeholder={t('pickList.addPlaceholder')}
          value=""
          options={[...bundled, ...GENERIC_FAMILIES, ...named]
            .filter((family) => !families.includes(family))
            .map((family) => ({
              value: family,
              label: nameOf(family),
              style: { fontFamily: formatFontList([family]) },
              note: sourceOf(family),
            }))}
          labelNew={(name) => t('fontField.addNamed', { name })}
          onOpen={() => {
            setOpenCount((count) => count + 1);
            void listInstalledFonts().then(setInstalled);
          }}
          onChange={add}
        />
        {isTauriEnvironment() && (
          <IconButton size="xs" label={t('files.import')} onClick={() => void importAndAdd()}>
            <FilePlus />
          </IconButton>
        )}
      </div>
    </div>
  );
}

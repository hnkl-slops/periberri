import { Palette, SlidersHorizontal } from 'lucide-react';
import { useSnapshot } from 'valtio';
import { en } from '../locales/en.ts';
import { useTranslation, type LocalizeKeys } from '../locales/index.ts';
import { studioStore, type ThemeValue } from '../state/studioStore.ts';
import { THEME_FILE } from '@periberri/builder';
import { getThemeValue, setThemeValue } from '../state/uiTheme.ts';
import { Accordion, AccordionItem } from './Accordion.tsx';
import { EmptyState } from './EmptyState.tsx';
import { Select } from './Select.tsx';
import { ThemeField } from './ThemeField.tsx';

const NO_PRESET = '__none__';

/** Splits `buttonHoverColor` into the group `button` and the name `hoverColor`. */
function splitToken(token: string): [group: string, name: string] {
  const match = /^(button|panel)([A-Z].*)$/.exec(token);
  return match ? [match[1]!, match[2]![0]!.toLowerCase() + match[2]!.slice(1)] : ['base', token];
}

interface ThemeEntry {
  readonly path: readonly string[];
  readonly name: string;
  readonly value: unknown;
  readonly formats?: readonly string[];
}

/** Whether `path` is how a frame is cut, while there is no picture of a frame to cut. */
function isCutWithoutFrame(values: readonly ThemeValue[], text: string | undefined, path: string): boolean {
  if (!/frameSlices$/i.test(path)) return false;
  const picture = path.replace(/Slices$/, 'Texture');
  return (getThemeValue(text, picture.split('.')) ?? values.find((entry) => entry.path === picture)?.value) === '';
}

/** Sorts what the game uses into sections. Names of presets are not edited here. */
function groupTheme(values: readonly ThemeValue[], text: string | undefined): Map<string, ThemeEntry[]> {
  const groups = new Map<string, ThemeEntry[]>();
  for (const { path: joined, value, formats } of values) {
    const path = joined.split('.');
    if (path.at(-1) === 'presetId' || isCutWithoutFrame(values, text, joined)) continue;
    const [group, name] = path[0] === 'tokens' ? splitToken(path[1]!) : [path.slice(0, -1).join('_'), path.at(-1)!];
    groups.set(group, [...(groups.get(group) ?? []), { path, name, value, formats }]);
  }
  return groups;
}

/** Edits the theme of the game: the values that the parts of its GUI on the screen have asked for. */
export function ThemeInspector() {
  const t = useTranslation();
  const snap = useSnapshot(studioStore);
  const { theme, presets } = snap.previewUi;
  const text = snap.project.files[THEME_FILE]?.content;
  const groups = groupTheme(theme as readonly ThemeValue[], text);

  if (groups.size === 0) {
    return <EmptyState icon={<Palette />} title={t('theme.unused')} description={t('theme.unusedHint')} />;
  }
  return (
    <Accordion>
      <AccordionItem title={t('theme.preset')} icon={<Palette className="size-3.5" />}>
        <Select
          size="xs"
          aria-label={t('theme.preset')}
          value={String(getThemeValue(text, ['preset']) ?? NO_PRESET)}
          options={[
            { value: NO_PRESET, label: t('common.none') },
            ...presets.map((id) => ({ value: id, label: id })),
          ]}
          onChange={(id) => setThemeValue(studioStore, ['preset'], id === NO_PRESET ? undefined : id)}
        />
      </AccordionItem>
      {[...groups].map(([group, entries]) => (
        <AccordionItem
          key={group}
          title={group in en.themeGroup ? t(`themeGroup.${group}` as LocalizeKeys) : group}
          icon={<SlidersHorizontal className="size-3.5" />}
        >
          <div className="flex flex-col gap-2">
            {entries.map((entry) => (
              <ThemeField key={entry.path.join('.')} {...entry} />
            ))}
          </div>
        </AccordionItem>
      ))}
    </Accordion>
  );
}

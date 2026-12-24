import { RotateCcw } from 'lucide-react';
import { useSnapshot } from 'valtio';
import { en } from '../locales/en.ts';
import { useTranslation, type LocalizeKeys } from '../locales/index.ts';
import { studioStore } from '../state/studioStore.ts';
import { IMAGE_FOLDER, THEME_FILE } from '@periberri/builder';
import { getThemeValue, setThemeValue } from '../state/uiTheme.ts';
import { FieldEditor } from './FieldEditor.tsx';
import { FileField } from './FileField.tsx';
import { FontField } from './FontField.tsx';
import { IconButton } from './IconButton.tsx';
import { InsetsField, isInsets } from './InsetsField.tsx';

/**
 * Edits one value of the theme file. It shows what the running game has, and a button to give the value back to the
 * code of the game once the file sets it. A value with `formats` is the path of a picture that ends with one of them.
 */
export function ThemeField({
  path,
  name,
  value,
  formats,
}: {
  path: readonly string[];
  name: string;
  value: unknown;
  formats?: readonly string[];
}) {
  const t = useTranslation();
  const text = useSnapshot(studioStore).project.files[THEME_FILE]?.content;
  const own = getThemeValue(text, path);
  const current = own ?? value;
  const setValue = (next: unknown) => setThemeValue(studioStore, path, next);
  const label = name in en.themeField ? t(`themeField.${name}` as LocalizeKeys) : name;
  return (
    <div className="flex items-end gap-1">
      <div className="min-w-0 flex-1">
        {formats ? (
          <FileField label={label} value={String(current)} formats={formats} importFolder={IMAGE_FOLDER} onChange={setValue} />
        ) : name === 'fontFamily' ? (
          <FontField label={label} value={String(current)} onChange={setValue} />
        ) : isInsets(current) ? (
          <InsetsField label={label} value={current} onChange={setValue} />
        ) : (
          <FieldEditor label={label} value={current} step={/opacity|scale/i.test(name) ? 0.05 : 1} onChange={setValue} />
        )}
      </div>
      {own !== undefined && (
        <IconButton size="xs" label={t('theme.reset', { name: label })} onClick={() => setThemeValue(studioStore, path, undefined)}>
          <RotateCcw />
        </IconButton>
      )}
    </div>
  );
}

import { parseAspectRatio } from '@periberri/builder';
import { COMMON_ASPECT_RATIOS } from '../data/aspectRatios.ts';
import { useTranslation } from '../locales/index.ts';
import { SearchSelect } from './SearchSelect.tsx';

/** Chooses the shape of the game in a desktop window. An empty `value` fills the window. */
export function AspectRatioSelect({
  value,
  onChange,
  'aria-label': ariaLabel,
}: {
  value: string;
  onChange: (aspectRatio: string) => void;
  'aria-label': string;
}) {
  const t = useTranslation();
  return (
    <SearchSelect
      aria-label={ariaLabel}
      value={value}
      options={[...new Set(['', ...COMMON_ASPECT_RATIOS, value])].map((ratio) => ({
        value: ratio,
        label: ratio === '' ? t('projectSettings.aspectRatioFree') : ratio,
      }))}
      searchPlaceholder={t('projectSettings.aspectRatioPlaceholder')}
      labelNew={(text) => (parseAspectRatio(text) === null ? null : t('projectSettings.aspectRatioCustom', { ratio: text }))}
      onChange={onChange}
    />
  );
}

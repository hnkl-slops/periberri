import { Moon, Sun } from 'lucide-react';
import { useSnapshot } from 'valtio';
import { Dialog } from '../components/Dialog.tsx';
import { Select } from '../components/Select.tsx';
import { ToggleGroup } from '../components/ToggleGroup.tsx';
import { useTranslation } from '../locales/index.ts';
import { setStudioLanguage, setStudioTheme, studioStore } from '../state/studioStore.ts';

/** The settings of Studio itself, which hold for every project. */
export function SettingsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useTranslation();
  const { language, theme } = useSnapshot(studioStore);
  return (
    <Dialog open={open} onOpenChange={onOpenChange} size="sm" title={t('settings.title')}>
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-4">
          {t('settings.language')}
          <Select
            className="w-40"
            aria-label={t('settings.language')}
            value={language}
            options={[
              { value: 'en', label: 'English' },
              { value: 'ja', label: '日本語' },
            ]}
            onChange={(next) => setStudioLanguage(studioStore, next)}
          />
        </div>
        <div className="flex items-center justify-between gap-4">
          {t('settings.theme')}
          <ToggleGroup
            aria-label={t('settings.theme')}
            value={theme}
            options={[
              { value: 'light', label: t('settings.light'), icon: <Sun /> },
              { value: 'dark', label: t('settings.dark'), icon: <Moon /> },
            ]}
            onValueChange={(next) => setStudioTheme(studioStore, next)}
          />
        </div>
      </div>
    </Dialog>
  );
}

import { File, FilePlus, TriangleAlert } from 'lucide-react';
import { type ReactNode, useEffect, useState } from 'react';
import { isTauriEnvironment, listProjectAssets, type ProjectAsset } from '../bridge/tauriBridge.ts';
import { useTranslation } from '../locales/index.ts';
import { studioStore } from '../state/studioStore.ts';
import { IconButton } from './IconButton.tsx';
import { importFile } from './importFile.ts';
import { SearchSelect } from './SearchSelect.tsx';
import { Thumbnail } from './Thumbnail.tsx';

const NO_FILE = '';
const PICTURE = /\.(?:png|jpe?g|webp|gif|svg)$/i;

/**
 * Chooses one of the project's assets whose name ends with one of `formats`, or a file from elsewhere on the disk,
 * which is copied into `importFolder`. `value` is the path from the project's root, and empty for no file.
 */
export function FileField({
  label,
  value,
  formats,
  importFolder,
  onChange,
}: {
  label: string;
  value: string;
  formats: readonly string[];
  importFolder: string;
  onChange: (path: string) => void;
}) {
  const t = useTranslation();
  const { rootPath } = studioStore.project;
  const [assets, setAssets] = useState<readonly ProjectAsset[] | null>(null);
  const [openCount, setOpenCount] = useState(0);

  // Files come and go while Studio runs, so every opening lists them anew.
  useEffect(() => {
    let isStale = false;
    void listProjectAssets(rootPath).then((listed) => {
      if (!isStale) setAssets(listed);
    });
    return () => {
      isStale = true;
    };
  }, [rootPath, value, openCount]);

  const files = (assets ?? []).filter(({ path }) => formats.some((format) => path.toLowerCase().endsWith(format)));
  const urls = new Map(files.map(({ path, url }) => [path, url]));
  // A name that the code of the game gives to a file is no path, and stays choosable.
  const isMissing = (path: string) => assets !== null && path.startsWith('content/') && !urls.has(path);
  const paths = [...new Set([NO_FILE, value, ...urls.keys()])];

  const labelOf = (path: string): string => {
    if (path === NO_FILE) return t('common.none');
    return path.startsWith(`${importFolder}/`) ? path.slice(importFolder.length + 1) : path;
  };

  const iconOf = (path: string): ReactNode => {
    if (path === NO_FILE) return null;
    const url = urls.get(path);
    if (url !== undefined && PICTURE.test(path)) return <Thumbnail url={url} />;
    const Icon = isMissing(path) ? TriangleAlert : File;
    return <Icon className="size-5 shrink-0 p-0.5 text-studio-muted" />;
  };

  const importAndChoose = async () => {
    const path = await importFile(formats, importFolder);
    if (path !== null) onChange(path);
  };

  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-studio-secondary">{label}</span>
      <div className="flex items-center gap-1">
        <SearchSelect
          size="sm"
          className="min-w-0 flex-1"
          aria-label={label}
          value={value}
          options={paths.map((path) => ({ value: path, label: labelOf(path), icon: iconOf(path) }))}
          onChange={onChange}
          onOpen={() => setOpenCount((count) => count + 1)}
        />
        {isTauriEnvironment() && (
          <IconButton size="xs" label={t('files.import')} onClick={() => void importAndChoose()}>
            <FilePlus />
          </IconButton>
        )}
      </div>
      {isMissing(value) && (
        <p role="status" className="text-xs text-studio-warm [overflow-wrap:anywhere]">
          {t('files.missing', { path: value })}
        </p>
      )}
    </div>
  );
}

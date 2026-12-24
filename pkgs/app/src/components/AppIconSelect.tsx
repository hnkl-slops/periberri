import { FileImage, TriangleAlert } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import periberriIconUrl from '../../src-tauri/icons/icon.png';
import { listProjectIcons, type ProjectIcons } from '../bridge/tauriBridge.ts';
import { findAppIconNotices, listAppIconPaths, NO_APP_ICON } from '../data/appIcon.ts';
import { useTranslation } from '../locales/index.ts';
import { SearchSelect } from './SearchSelect.tsx';
import { Thumbnail } from './Thumbnail.tsx';

const NOTICE_KEYS = {
  unreadable: 'projectSettings.iconsUnreadable',
  missing: 'projectSettings.iconMissing',
  noCandidates: 'projectSettings.noIconFiles',
} as const;

/** Chooses the icon of the app from the files of the project at `rootPath`. `value` is a path from its root. */
export function AppIconSelect({
  rootPath,
  value,
  onChange,
  'aria-label': ariaLabel,
}: {
  rootPath: string;
  value: string;
  onChange: (path: string) => void;
  'aria-label': string;
}) {
  const t = useTranslation();
  const noticeId = useId();
  const [icons, setIcons] = useState<ProjectIcons | null>();
  const [openCount, setOpenCount] = useState(0);
  const current = value.trim();

  // Files come and go while Studio runs, so every opening lists them anew.
  useEffect(() => {
    let isStale = false;
    void listProjectIcons(rootPath, current).then((listed) => {
      if (!isStale) setIcons(listed);
    });
    return () => {
      isStale = true;
    };
  }, [rootPath, current, openCount]);

  const files = icons?.files ?? [];
  const notices = findAppIconNotices(icons, current);
  const urls = new Map(files.map((file) => [file.path, file.url]));

  const renderIcon = (path: string) => {
    if (path === NO_APP_ICON) return <Thumbnail url={periberriIconUrl} />;
    const url = urls.get(path);
    if (url && /\.png$/i.test(path)) return <Thumbnail url={url} />;
    const Icon = path === current && notices.includes('missing') ? TriangleAlert : FileImage;
    return <Icon className="size-5 shrink-0 p-0.5 text-studio-muted" />;
  };

  return (
    <>
      <SearchSelect
        aria-label={ariaLabel}
        aria-describedby={notices.length > 0 ? noticeId : undefined}
        value={current}
        options={listAppIconPaths(files, current).map((path) => ({
          value: path,
          label: path === NO_APP_ICON ? t('projectSettings.periberriIcon') : path,
          icon: renderIcon(path),
        }))}
        onChange={onChange}
        onOpen={() => setOpenCount((count) => count + 1)}
      />
      <div id={noticeId} role="status" className="flex flex-col gap-1 leading-relaxed empty:hidden">
        {notices.map((notice) => (
          <p key={notice}>{t(NOTICE_KEYS[notice], { path: current })}</p>
        ))}
      </div>
    </>
  );
}

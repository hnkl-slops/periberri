import { X } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useSnapshot } from 'valtio';
import { useTranslation } from '../locales/index.ts';
import { closeScriptTab, studioStore } from '../state/studioStore.ts';
import { cn } from '../utils/cn.ts';
import { IconButton } from './IconButton.tsx';
import { TabsList, TabsTrigger } from './Tabs.tsx';

/** The name on the tab of `path`: its file name, with its folder when another open file has the same name. */
export function scriptTabLabel(path: string, openPaths: readonly string[]): string {
  const segments = path.split('/');
  const name = segments.at(-1)!;
  const isShared = openPaths.some((other) => other !== path && other.split('/').at(-1) === name);
  return isShared ? segments.slice(-2).join('/') : name;
}

/** The tabs of the open files, inside a `TabsRoot` whose value is the path in front. */
export function ScriptTabs() {
  const t = useTranslation();
  const { openScriptPaths, activeScriptPath, dirtyFiles } = useSnapshot(studioStore);
  const activeTabRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    activeTabRef.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeScriptPath]);

  return (
    <TabsList
      aria-label={t('script.openFiles')}
      className="overflow-x-auto border-b border-studio-border bg-studio-sidebar [scrollbar-width:none]"
    >
      {openScriptPaths.map((path) => (
        <div
          key={path}
          ref={path === activeScriptPath ? activeTabRef : undefined}
          className="group relative shrink-0"
          title={path}
          onAuxClick={(e) => {
            if (e.button === 1) closeScriptTab(studioStore, path);
          }}
        >
          <TabsTrigger value={path} className={cn('font-mono', openScriptPaths.length > 1 ? 'pr-7' : undefined)}>
            {scriptTabLabel(path, openScriptPaths)}
            {dirtyFiles.includes(path) && (
              <span className="ml-1 text-studio-warm" aria-label={t('script.unsaved')}>
                ●
              </span>
            )}
          </TabsTrigger>
          {openScriptPaths.length > 1 && (
            <IconButton
              size="xs"
              label={t('script.closeTab', { path })}
              className={cn(
                'absolute right-1 top-1 size-5 focus-visible:opacity-100 group-hover:opacity-100',
                path !== activeScriptPath && 'opacity-0',
              )}
              onClick={() => closeScriptTab(studioStore, path)}
            >
              <X />
            </IconButton>
          )}
        </div>
      ))}
    </TabsList>
  );
}

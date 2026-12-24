import { useEffect } from 'react';
import { useSnapshot } from 'valtio';
import { ToastProvider } from './components/Toast.tsx';
import { cn } from './utils/cn.ts';
import {
  listExamplePaths,
  openProjectFolder,
  setStudioTheme,
  studioStore,
  type StudioTheme,
} from './state/studioStore.ts';
import { MainWorkspace } from './views/MainWorkspace.tsx';

export interface PeriBerriStudioEmbedProps {
  /** Tailwind height class for the embedded Studio frame (default: `h-[720px]`). */
  heightClass?: string;
  /** Optional initial Light/Dark theme when mounted. */
  initialTheme?: StudioTheme;
  className?: string;
}

/**
 * Self-contained embeddable PeriBerri Studio component exported from `@periberri/app`
 * so `@periberri/website` (or docs) can mount the real interactive Studio inline.
 */
export function PeriBerriStudioEmbed({
  heightClass = 'h-[720px]',
  initialTheme,
  className,
}: PeriBerriStudioEmbedProps) {
  const snap = useSnapshot(studioStore);

  useEffect(() => {
    if (initialTheme) {
      setStudioTheme(studioStore, initialTheme);
    }
  }, [initialTheme]);

  // Visitors land in a working project instead of the project picker.
  useEffect(() => {
    const firstExample = listExamplePaths(studioStore.examplesRoot)[0];
    if (!studioStore.projectOpen && firstExample) {
      void openProjectFolder(studioStore, firstExample);
    }
  }, []);

  return (
    <ToastProvider maxToasts={3}>
      <div
        data-theme={snap.theme}
        className={cn(
          'relative w-full overflow-hidden rounded-xl border border-studio-border bg-studio-canvas text-studio-fg shadow-xl',
          heightClass,
          className,
        )}
      >
        <MainWorkspace embedded />
      </div>
    </ToastProvider>
  );
}

export {
  setStudioTheme,
  studioStore,
  type StudioTheme,
} from './state/studioStore.ts';

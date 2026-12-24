import { ExternalLink } from 'lucide-react';
import { Button } from './Button.tsx';
import { openHelpLink } from '../bridge/tauriBridge.ts';
import { appendLog, studioStore } from '../state/studioStore.ts';
import type { HelpLink } from '../types/project.ts';

/** Buttons that open the pages where a missing tool comes from. */
export function HelpLinks({ links }: { links: readonly HelpLink[] }) {
  if (links.length === 0) return null;
  return (
    <span className="mt-1.5 flex flex-wrap gap-1.5">
      {links.map(({ label, url }) => (
        <Button
          key={url}
          size="xs"
          title={url}
          onClick={() => {
            openHelpLink(url).catch((err) => appendLog(studioStore, 'Tauri', 'error', `${url}: ${err}`));
          }}
        >
          {label}
          <ExternalLink className="size-3" />
        </Button>
      ))}
    </span>
  );
}

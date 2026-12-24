import { Code2 } from 'lucide-react';
import type { ReactNode } from 'react';
import { IconButton } from './IconButton.tsx';

/** A field with a button that goes to the code of what it names. `onOpenCode` is null when there is none. */
export function CodeField({
  label,
  codeLabel,
  onOpenCode,
  children,
}: {
  label: string;
  codeLabel: string;
  onOpenCode: (() => void) | null;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-studio-secondary">{label}</span>
      <div className="flex items-center gap-1">
        <div className="min-w-0 flex-1">{children}</div>
        <IconButton size="xs" label={codeLabel} disabled={onOpenCode === null} onClick={() => onOpenCode?.()}>
          <Code2 />
        </IconButton>
      </div>
    </div>
  );
}

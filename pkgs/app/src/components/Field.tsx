import type { ReactNode } from 'react';

/** A form control under its label. */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5 text-xs text-studio-secondary">
      {label}
      {children}
    </label>
  );
}

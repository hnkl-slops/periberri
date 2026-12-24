import { type ReactNode, useRef } from 'react';
import { cn } from '../utils/cn.ts';

/**
 * One of several panes that take turns in the same place. It is made when it is first shown and only hidden after
 * that, so its scroll positions, selections and running game are still there when the user comes back. It keeps its
 * size while hidden. The parent has to be positioned.
 */
export function KeptPane({ active, children }: { active: boolean; children: ReactNode }) {
  const openedRef = useRef(active);
  if (active) openedRef.current = true;
  if (!openedRef.current) return null;
  return (
    <div inert={!active} className={cn('absolute inset-0', !active && 'invisible')}>
      {children}
    </div>
  );
}

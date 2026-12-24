import { Tooltip as BaseTooltip } from "@base-ui/react/tooltip";
import type { ReactElement } from "react";

/** Explains `children` while the pointer is on it or it has the focus. */
export function Tooltip({ title, description, children }: { title: string; description?: string; children: ReactElement }) {
  return (
    <BaseTooltip.Root disableHoverablePopup>
      <BaseTooltip.Trigger delay={200} render={children} />
      <BaseTooltip.Portal>
        <BaseTooltip.Positioner side="top" sideOffset={6} collisionPadding={8} className="z-50">
          <BaseTooltip.Popup className="studio-popover max-w-64 rounded-md border border-studio-border bg-studio-elevated px-2.5 py-1.5 text-xs text-studio-fg">
            <div className="font-medium">{title}</div>
            {description && <div className="mt-0.5 leading-relaxed text-studio-secondary">{description}</div>}
          </BaseTooltip.Popup>
        </BaseTooltip.Positioner>
      </BaseTooltip.Portal>
    </BaseTooltip.Root>
  );
}

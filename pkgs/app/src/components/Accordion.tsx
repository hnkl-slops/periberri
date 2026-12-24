import { Collapsible } from "@base-ui/react/collapsible";
import { ChevronRight, Lock } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "../locales/index.ts";

/** A column of sections that each open and close on their own. */
export function Accordion({ children }: { children: ReactNode }) {
  return <div className="flex flex-col divide-y divide-studio-border">{children}</div>;
}

export type AccordionItemProps = {
  title: ReactNode;
  subtitle?: ReactNode;
  icon?: ReactNode;
  /** Marks this section as locked by a `use` RequireComponent dependency. */
  locked?: boolean;
  /** Tooltip explaining which component requires this section. */
  lockReason?: string;
  /** Optional header action controls (e.g., reset/remove button). */
  actions?: ReactNode;
  defaultOpen?: boolean;
  children: ReactNode;
};

/**
 * Collapsible inspector component section with optional `use` RequireComponent
 * lock badge and action slot.
 */
export function AccordionItem({
  title,
  subtitle,
  icon,
  locked = false,
  lockReason,
  actions,
  defaultOpen = true,
  children,
}: AccordionItemProps) {
  const t = useTranslation();
  return (
    <Collapsible.Root render={<section />} defaultOpen={defaultOpen} className="bg-studio-canvas">
      <div className="flex h-8 items-center gap-1.5 bg-studio-sidebar/80 px-2.5 select-none">
        <Collapsible.Trigger className="group flex flex-1 min-w-0 items-center gap-1.5 text-left text-xs font-medium text-studio-fg cursor-pointer outline-none focus-visible:text-studio-accent-ink">
          <ChevronRight className="size-3.5 shrink-0 text-studio-muted transition-transform duration-150 group-data-panel-open:rotate-90 group-data-panel-open:text-studio-secondary" />
          {icon && <span className="shrink-0 text-studio-muted">{icon}</span>}
          <span className="truncate">{title}</span>
          {subtitle && (
            <span className="truncate text-xs font-normal text-studio-muted">
              {subtitle}
            </span>
          )}
        </Collapsible.Trigger>

        {locked && (
          <span
            title={lockReason}
            className="inline-flex h-4.5 items-center gap-1 rounded-md border border-studio-warm/25 bg-studio-warm/10 px-1.5 text-[11px] font-medium text-studio-warm shrink-0"
          >
            <Lock className="size-2.5" />
            <span>{t('parts.required')}</span>
          </span>
        )}

        {actions && <div className="flex items-center gap-0.5 shrink-0">{actions}</div>}
      </div>

      <Collapsible.Panel className="px-3 py-2.5 text-xs text-studio-fg">{children}</Collapsible.Panel>
    </Collapsible.Root>
  );
}

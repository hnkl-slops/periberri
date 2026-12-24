import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../utils/cn.ts";

export type BreadcrumbItem = {
  id: string;
  label: string;
  icon?: ReactNode;
  onClick?: () => void;
};

export type EditingScopeBreadcrumbProps = {
  items: readonly BreadcrumbItem[];
  actions?: ReactNode;
  className?: string;
};

export function EditingScopeBreadcrumb({
  items,
  actions,
  className,
}: EditingScopeBreadcrumbProps) {
  return (
    <div
      className={cn(
        "flex h-7 w-full items-center justify-between gap-2 border-b border-studio-border bg-studio-sidebar px-3 text-xs select-none shrink-0",
        className,
      )}
    >
      <nav
        aria-label="Editing scope"
        className="flex items-center gap-0.5 min-w-0 overflow-x-auto"
      >
        {items.map((item, idx) => {
          const isLast = idx === items.length - 1;
          const clickable = !isLast && Boolean(item.onClick);
          return (
            <div key={item.id} className="flex items-center gap-0.5 shrink-0">
              {idx > 0 && (
                <ChevronRight
                  className="size-3 text-studio-muted shrink-0"
                  aria-hidden="true"
                />
              )}
              {clickable ? (
                <button
                  type="button"
                  onClick={item.onClick}
                  className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-studio-secondary hover:bg-studio-subtle hover:text-studio-fg transition-colors cursor-pointer"
                >
                  {item.icon && (
                    <span className="shrink-0 flex items-center text-studio-muted">
                      {item.icon}
                    </span>
                  )}
                  <span className="truncate max-w-44">{item.label}</span>
                </button>
              ) : (
                <span
                  aria-current={isLast ? "page" : undefined}
                  className={cn(
                    "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5",
                    isLast
                      ? "bg-studio-elevated font-medium text-studio-fg border border-studio-border shadow-2xs"
                      : "text-studio-secondary",
                  )}
                >
                  {item.icon && (
                    <span className="shrink-0 flex items-center text-studio-muted">
                      {item.icon}
                    </span>
                  )}
                  <span className="truncate max-w-48">{item.label}</span>
                </span>
              )}
            </div>
          );
        })}
      </nav>

      {actions && (
        <div className="flex items-center gap-1 shrink-0">{actions}</div>
      )}
    </div>
  );
}

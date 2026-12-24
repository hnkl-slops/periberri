import type { ReactNode } from "react";
import { cn } from "../utils/cn.ts";

export type EmptyStateProps = {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  /** Buttons that let the user leave the empty state. */
  actions?: ReactNode;
  className?: string;
};

/** Explains why a pane has nothing to show and what can be done about it. */
export function EmptyState({
  icon,
  title,
  description,
  actions,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-1.5 px-6 py-8 text-center",
        className,
      )}
    >
      {icon && (
        <span className="mb-1 flex text-studio-muted [&_svg]:size-5">{icon}</span>
      )}
      <p className="text-[13px] font-medium text-studio-fg">{title}</p>
      {description && (
        <div className="max-w-sm text-xs leading-relaxed text-studio-secondary [overflow-wrap:anywhere]">
          {description}
        </div>
      )}
      {actions && <div className="mt-2 flex items-center gap-2">{actions}</div>}
    </div>
  );
}

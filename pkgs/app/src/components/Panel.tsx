import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "../utils/cn.ts";

export type PanelProps = HTMLAttributes<HTMLDivElement>;

export function Panel({ className, ...props }: PanelProps) {
  return (
    <div
      className={cn(
        "flex h-full w-full min-h-0 min-w-0 flex-col overflow-hidden bg-studio-canvas text-studio-fg",
        className,
      )}
      {...props}
    />
  );
}

export type PanelHeaderProps = {
  icon?: ReactNode;
  title?: ReactNode;
  subtitle?: ReactNode;
  tabs?: ReactNode;
  actions?: ReactNode;
  className?: string;
};

export function PanelHeader({
  icon,
  title,
  subtitle,
  tabs,
  actions,
  className,
}: PanelHeaderProps) {
  return (
    <div
      className={cn(
        "flex h-9 shrink-0 items-center justify-between gap-2 border-b border-studio-border bg-studio-sidebar px-3 select-none",
        className,
      )}
    >
      <div className="flex items-center gap-1.5 min-w-0">
        {icon && (
          <span className="shrink-0 flex items-center text-studio-muted">
            {icon}
          </span>
        )}
        {title && (
          <h2 className="truncate text-xs font-semibold text-studio-fg">
            {title}
          </h2>
        )}
        {subtitle && (
          <span className="min-w-0 shrink-[999] truncate text-xs text-studio-muted">
            {subtitle}
          </span>
        )}
        {tabs && <div className="flex items-center ml-1">{tabs}</div>}
      </div>

      {actions && (
        <div className="flex items-center gap-1 shrink-0">{actions}</div>
      )}
    </div>
  );
}

export type SectionProps = {
  title: ReactNode;
  /** Short status text next to the title. */
  meta?: ReactNode;
  actions?: ReactNode;
  /** Draws a rule under the title. Defaults to `true`. */
  ruled?: boolean;
  children: ReactNode;
  className?: string;
};

/** Titled block of a page or a dialog. Groups by spacing, without a surrounding box. */
export function Section({ title, meta, actions, ruled = true, children, className }: SectionProps) {
  return (
    <section className={cn("flex flex-col gap-3", className)}>
      <header
        className={cn(
          "flex min-h-7 items-center justify-between gap-3",
          ruled && "border-b border-studio-border pb-2",
        )}
      >
        <div className="flex min-w-0 items-baseline gap-2">
          <h3 className="shrink-0 text-[13px] font-semibold text-studio-fg">{title}</h3>
          {meta != null && <span className="truncate text-xs text-studio-muted">{meta}</span>}
        </div>
        {actions}
      </header>
      {children}
    </section>
  );
}

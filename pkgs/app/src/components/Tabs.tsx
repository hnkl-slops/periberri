import {
  createContext,
  type ReactNode,
  useContext,
  useId,
  useState,
} from "react";
import { cn } from "../utils/cn.ts";

type TabsVariant = "underline" | "pills" | "chrome";
type TabsSize = "xs" | "sm" | "md";

type TabsContextValue = {
  value: string;
  setValue: (next: string) => void;
  variant: TabsVariant;
  size: TabsSize;
  baseId: string;
};

const TabsContext = createContext<TabsContextValue | null>(null);

function useTabsContext(): TabsContextValue {
  const ctx = useContext(TabsContext);
  if (!ctx) {
    throw new Error("Tabs subcomponents must be rendered inside <TabsRoot>.");
  }
  return ctx;
}

export type TabsRootProps = {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  variant?: TabsVariant;
  size?: TabsSize;
  children: ReactNode;
  className?: string;
};

export function TabsRoot({
  value: controlledValue,
  defaultValue = "",
  onValueChange,
  variant = "underline",
  size = "sm",
  children,
  className,
}: TabsRootProps) {
  const [uncontrolledValue, setUncontrolledValue] = useState(defaultValue);
  const value =
    controlledValue !== undefined ? controlledValue : uncontrolledValue;
  const baseId = useId();

  const setValue = (next: string) => {
    if (controlledValue === undefined) {
      setUncontrolledValue(next);
    }
    onValueChange?.(next);
  };

  return (
    <TabsContext.Provider value={{ value, setValue, variant, size, baseId }}>
      <div className={cn("flex flex-col min-h-0", className)}>{children}</div>
    </TabsContext.Provider>
  );
}

export type TabsListProps = {
  children: ReactNode;
  className?: string;
  "aria-label"?: string;
};

export function TabsList({
  children,
  className,
  "aria-label": ariaLabel,
}: TabsListProps) {
  const { variant } = useTabsContext();

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className={cn(
        "flex items-center shrink-0 select-none",
        variant === "underline" && "border-b border-studio-border gap-1 px-2",
        variant === "pills" &&
          "inline-flex rounded-md border border-studio-border bg-studio-subtle p-0.5 gap-0.5",
        variant === "chrome" &&
          "gap-0.5 px-1.5 pt-1",
        className,
      )}
    >
      {children}
    </div>
  );
}

export type TabsTriggerProps = {
  value: string;
  icon?: ReactNode;
  badge?: ReactNode;
  disabled?: boolean;
  children: ReactNode;
  className?: string;
};

const TRIGGER_SIZES: Record<TabsSize, string> = {
  xs: "h-6 px-2 text-xs",
  sm: "h-7 px-2.5 text-xs",
  md: "h-8 px-3 text-[13px]",
};

export function TabsTrigger({
  value,
  icon,
  badge,
  disabled = false,
  children,
  className,
}: TabsTriggerProps) {
  const ctx = useTabsContext();
  const active = ctx.value === value;

  return (
    <button
      id={`${ctx.baseId}-tab-${value}`}
      type="button"
      role="tab"
      aria-selected={active}
      aria-controls={`${ctx.baseId}-panel-${value}`}
      disabled={disabled}
      onClick={() => !disabled && ctx.setValue(value)}
      className={cn(
        "relative inline-flex items-center gap-1.5 font-medium transition-colors cursor-pointer whitespace-nowrap",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-studio-accent/50",
        "disabled:pointer-events-none disabled:opacity-40",
        TRIGGER_SIZES[ctx.size],
        ctx.variant === "underline" && [
          "border-b-2 -mb-px",
          active
            ? "border-studio-fg text-studio-fg"
            : "border-transparent text-studio-muted hover:text-studio-fg",
        ],
        ctx.variant === "pills" && [
          "rounded-[5px]",
          active
            ? "bg-studio-elevated text-studio-fg shadow-2xs ring-1 ring-studio-border/80"
            : "text-studio-secondary hover:text-studio-fg",
        ],
        ctx.variant === "chrome" && [
          "rounded-t-md border border-b-0 -mb-px",
          active
            ? "border-studio-border bg-studio-canvas text-studio-fg"
            : "border-transparent bg-transparent text-studio-muted hover:text-studio-fg hover:bg-studio-subtle/60",
        ],
        className,
      )}
    >
      {icon && <span className="shrink-0 flex items-center">{icon}</span>}
      <span>{children}</span>
      {badge && <span className="shrink-0">{badge}</span>}
    </button>
  );
}

export type TabsContentProps = {
  value: string;
  forceMount?: boolean;
  children: ReactNode;
  className?: string;
};

export function TabsContent({
  value,
  forceMount = false,
  children,
  className,
}: TabsContentProps) {
  const ctx = useTabsContext();
  const active = ctx.value === value;

  if (!active && !forceMount) return null;

  return (
    <div
      id={`${ctx.baseId}-panel-${value}`}
      role="tabpanel"
      aria-labelledby={`${ctx.baseId}-tab-${value}`}
      hidden={!active}
      className={cn(
        "flex-1 min-h-0 outline-none",
        !active && "hidden",
        className,
      )}
    >
      {children}
    </div>
  );
}

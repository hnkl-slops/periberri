import { Toast as BaseToast } from "@base-ui/react/toast";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Info,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../utils/cn.ts";
import { useTranslation } from "../locales/index.ts";

type ToastVariant = "info" | "success" | "warning" | "error";

export type ToastOptions = {
  title: string;
  description?: string;
  variant: ToastVariant;
};

const VARIANT_STYLES: Record<
  ToastVariant,
  { border: string; icon: ReactNode }
> = {
  info: {
    border: "border-studio-border",
    icon: <Info className="size-4 shrink-0 text-studio-accent" />,
  },
  success: {
    border: "border-studio-success/35",
    icon: <CheckCircle2 className="size-4 shrink-0 text-studio-success" />,
  },
  warning: {
    border: "border-studio-warm/40",
    icon: <AlertTriangle className="size-4 shrink-0 text-studio-warm" />,
  },
  error: {
    border: "border-studio-danger/40",
    icon: <AlertCircle className="size-4 shrink-0 text-studio-danger" />,
  },
};

const toastManager = BaseToast.createToastManager<{ variant: ToastVariant }>();

/** Shows a notification in the `ToastProvider` on the page. */
export function toast({ title, description, variant }: ToastOptions): void {
  toastManager.add({ title, description, priority: variant === "error" ? "high" : "low", data: { variant } });
}

export type ToastProviderProps = {
  children: ReactNode;
  /** How many notifications show at once. Older ones wait until there is room. */
  maxToasts: number;
};

export function ToastProvider({ children, maxToasts }: ToastProviderProps) {
  return (
    <BaseToast.Provider toastManager={toastManager} limit={maxToasts} timeout={4000}>
      {children}
      <BaseToast.Portal>
        <BaseToast.Viewport className="pointer-events-none fixed right-3 bottom-3 z-[60] flex w-80 max-w-[calc(100vw-1.5rem)] flex-col-reverse gap-2 outline-none">
          <ToastList />
        </BaseToast.Viewport>
      </BaseToast.Portal>
    </BaseToast.Provider>
  );
}

function ToastList() {
  const t = useTranslation();
  const { toasts } = BaseToast.useToastManager<{ variant: ToastVariant }>();
  return toasts.map((item) => {
    const style = VARIANT_STYLES[item.data!.variant];
    return (
      <BaseToast.Root
        key={item.id}
        toast={item}
        // Dragging selects the text of the message instead of swiping it away.
        swipeDirection={[]}
        className={cn(
          "studio-popover pointer-events-auto flex w-full items-start gap-2.5 rounded-lg border bg-studio-elevated px-3.5 py-2.5 text-xs text-studio-fg data-limited:hidden",
          style.border,
        )}
      >
        <span className="mt-0.5">{style.icon}</span>
        <BaseToast.Content className="flex-1 min-w-0">
          <BaseToast.Title className="font-medium leading-snug text-studio-fg" />
          <BaseToast.Description className="mt-0.5 text-xs leading-relaxed text-studio-secondary" />
        </BaseToast.Content>
        <BaseToast.Close
          aria-label={t('parts.dismissNotification')}
          className="flex size-5 shrink-0 items-center justify-center rounded-md text-studio-muted hover:bg-studio-subtle hover:text-studio-fg transition-colors cursor-pointer"
        >
          <X className="size-3.5" />
        </BaseToast.Close>
      </BaseToast.Root>
    );
  });
}

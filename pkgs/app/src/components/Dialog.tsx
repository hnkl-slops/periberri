import { Dialog as BaseDialog } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { type ReactNode, type RefObject, useRef } from "react";
import { cn } from "../utils/cn.ts";
import { useTranslation } from "../locales/index.ts";

export type DialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  /** `sm` is for a question, `xl` for a dialog that holds a tool of its own. */
  size: "sm" | "xl";
  closeOnBackdropClick?: boolean;
  closeOnEscape?: boolean;
  /** What has the focus first. It is the dialog itself without one, so that Enter does not press whichever button comes first. */
  initialFocus?: RefObject<HTMLElement | null>;
  /** The buttons that answer the dialog. Without them it gets a close button in its corner. */
  footer?: ReactNode;
  children?: ReactNode;
};

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  size,
  closeOnBackdropClick = true,
  closeOnEscape = true,
  initialFocus,
  footer,
  children,
}: DialogProps) {
  const t = useTranslation();
  const popupRef = useRef<HTMLDivElement>(null);

  return (
    <BaseDialog.Root
      open={open}
      disablePointerDismissal={!closeOnBackdropClick}
      onOpenChange={(next, details) => {
        if (details.reason === "escape-key" && !closeOnEscape) return;
        onOpenChange(next);
      }}
    >
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="fixed inset-0 z-50 bg-black/25 transition-opacity duration-150 data-starting-style:opacity-0" />
        <BaseDialog.Viewport className="fixed inset-0 z-50 flex items-center justify-center p-6">
          <BaseDialog.Popup
            ref={popupRef}
            initialFocus={initialFocus ?? popupRef}
            className={cn(
              "studio-popover relative flex max-h-full w-full flex-col rounded-2xl bg-studio-elevated text-studio-fg outline-none",
              "transition-[opacity,scale] duration-150 data-starting-style:scale-97 data-starting-style:opacity-0",
              size === "sm" ? "max-w-sm" : "max-w-4xl",
            )}
          >
            <div className={cn("shrink-0 px-6 pt-5", !footer && "pr-14")}>
              <BaseDialog.Title className="text-[15px] font-semibold leading-snug [overflow-wrap:anywhere]">
                {title}
              </BaseDialog.Title>
              {description && (
                <BaseDialog.Description className="mt-1.5 text-xs leading-relaxed text-studio-secondary">
                  {description}
                </BaseDialog.Description>
              )}
            </div>

            {children && (
              <div className={cn("min-h-0 flex-1 overflow-y-auto px-6 pt-4 text-xs", !footer && "pb-6")}>
                {children}
              </div>
            )}

            {footer && <div className="flex shrink-0 items-center justify-end gap-2 px-6 pt-5 pb-5">{footer}</div>}

            {!footer && (
              <BaseDialog.Close
                aria-label={t('parts.closeDialog')}
                className="absolute top-4 right-4 flex size-7 items-center justify-center rounded-full text-studio-muted hover:bg-studio-subtle hover:text-studio-fg transition-colors cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-studio-accent/50"
              >
                <X className="size-4" />
              </BaseDialog.Close>
            )}
          </BaseDialog.Popup>
        </BaseDialog.Viewport>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  );
}

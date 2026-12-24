import { Menu as BaseMenu } from "@base-ui/react/menu";
import { cn } from "../utils/cn.ts";

/** Props of a Base UI part whose `className` is a plain string. */
type WithClassName<Props> = Omit<Props, "className"> & { className?: string };

/** The Base UI menu in the look of the studio. */
export const Menu = {
  Root: BaseMenu.Root,
  Trigger: MenuTrigger,
  Portal: BaseMenu.Portal,
  Positioner: MenuPositioner,
  Popup: MenuPopup,
  Item: MenuItem,
  CheckboxItem: MenuCheckboxItem,
  Separator: MenuSeparator,
};

const itemClassName = cn(
  "flex w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-studio-fg outline-none select-none",
  "data-highlighted:bg-studio-subtle",
  "data-disabled:pointer-events-none data-disabled:opacity-40",
);

function MenuTrigger({ className, ...props }: WithClassName<BaseMenu.Trigger.Props>) {
  return (
    <BaseMenu.Trigger
      className={cn(
        "h-6 cursor-pointer rounded-md px-2 text-xs font-medium text-studio-secondary outline-none transition-colors",
        "hover:bg-studio-subtle hover:text-studio-fg focus-visible:ring-2 focus-visible:ring-studio-accent/50",
        "data-popup-open:bg-studio-subtle data-popup-open:text-studio-fg",
        className,
      )}
      {...props}
    />
  );
}

function MenuPositioner({ className, ...props }: WithClassName<BaseMenu.Positioner.Props>) {
  return <BaseMenu.Positioner className={cn("z-50 outline-none", className)} {...props} />;
}

function MenuPopup({ className, ...props }: WithClassName<BaseMenu.Popup.Props>) {
  return (
    <BaseMenu.Popup
      className={cn(
        "studio-popover min-w-52 rounded-lg border border-studio-border bg-studio-elevated p-1 outline-none",
        className,
      )}
      {...props}
    />
  );
}

function MenuItem({ className, ...props }: WithClassName<BaseMenu.Item.Props>) {
  return <BaseMenu.Item className={cn(itemClassName, className)} {...props} />;
}

function MenuCheckboxItem({ className, ...props }: WithClassName<BaseMenu.CheckboxItem.Props>) {
  return <BaseMenu.CheckboxItem className={cn(itemClassName, className)} {...props} />;
}

function MenuSeparator({ className, ...props }: WithClassName<BaseMenu.Separator.Props>) {
  return <BaseMenu.Separator className={cn("my-1 h-px bg-studio-border", className)} {...props} />;
}

import { Menubar as BaseMenubar } from "@base-ui/react/menubar";
import { Check } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "../utils/cn.ts";
import { Menu } from "./Menu.tsx";

/** A row of menus that open next to each other, as in a desktop app. */
export const Menubar = {
  Root: MenubarRoot,
  Menu: MenubarMenu,
  Item: MenubarItem,
  Separator: Menu.Separator,
};

type MenubarRootProps = Omit<BaseMenubar.Props, "className"> & { className?: string };

function MenubarRoot({ className, ...props }: MenubarRootProps) {
  return <BaseMenubar className={cn("flex items-center gap-0.5", className)} {...props} />;
}

type MenubarMenuProps = {
  trigger: ReactNode;
  /** The element the menu opens in. Defaults to `<body>`. */
  container?: ComponentProps<typeof Menu.Portal>["container"];
  children: ReactNode;
};

function MenubarMenu({ trigger, container, children }: MenubarMenuProps) {
  return (
    <Menu.Root>
      <Menu.Trigger>{trigger}</Menu.Trigger>
      <Menu.Portal container={container}>
        <Menu.Positioner align="start" sideOffset={4}>
          <Menu.Popup>{children}</Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

type MenubarItemProps = {
  children: ReactNode;
  icon?: ReactNode;
  shortcut?: string;
  /** Makes the item one that is on or off. */
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
  onClick?: () => void;
};

function MenubarItem({ children, icon, shortcut, checked, disabled, danger, onClick }: MenubarItemProps) {
  const className = danger ? "text-studio-danger data-highlighted:bg-studio-danger/10" : undefined;
  const content = (
    <>
      <span className="flex size-3.5 shrink-0 items-center justify-center text-studio-muted">
        {checked ? <Check className="size-3.5 text-studio-accent-ink" /> : icon}
      </span>
      <span className="flex-1 truncate">{children}</span>
      {shortcut && (
        <span className="ml-4 shrink-0 font-mono text-[11px] text-studio-muted">{shortcut}</span>
      )}
    </>
  );
  if (checked === undefined) {
    return (
      <Menu.Item disabled={disabled} onClick={onClick} className={className}>
        {content}
      </Menu.Item>
    );
  }
  return (
    <Menu.CheckboxItem checked={checked} disabled={disabled} closeOnClick onClick={onClick} className={className}>
      {content}
    </Menu.CheckboxItem>
  );
}

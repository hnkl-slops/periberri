import { type ReactNode, useRef } from "react";
import { Menubar } from "./Menubar.tsx";
import { cn } from "../utils/cn.ts";
import { useEventCallback } from "../utils/hooks.ts";
import { useTranslation } from "../locales/index.ts";

export type MenuBarActionItem = {
  type?: "item";
  id: string;
  label: string;
  shortcut?: string;
  icon?: ReactNode;
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
  onSelect?: () => void;
};

export type MenuBarSeparatorItem = {
  type: "separator";
  id?: string;
};

export type MenuBarItem = MenuBarActionItem | MenuBarSeparatorItem;

export type MenuBarGroup = {
  id: string;
  label: string;
  /** The address of a picture that stands in the bar for the label. */
  iconUrl?: string;
  items: readonly MenuBarItem[];
};

export type DesktopMenuBarProps = {
  /** Top-level menus (File / Edit / Scene / Build / Help). */
  menus: readonly MenuBarGroup[];
  /** Active project name shown near the right / title area. */
  projectTitle?: string;
  /** Optional secondary badge or path hint next to projectTitle. */
  projectBadge?: ReactNode;
  onProjectTitleClick?: () => void;
  /** Center transport bar slot (Play / Pause / Step / Stop / Native Run). */
  transportSlot?: ReactNode;
  /** AutoSaveRing slot rendered near the project title. */
  autoSaveSlot?: ReactNode;
  /** Adds left inset padding for macOS traffic light window controls in Tauri. */
  macTrafficLightsInset?: boolean;
  /** Called when the empty drag bar is double-clicked (e.g. maximize window). */
  onDragRegionDoubleClick?: () => void;
  className?: string;
};

type TauriInternals = {
  invoke: (cmd: string) => Promise<unknown>;
};

export function DesktopMenuBar({
  menus,
  projectTitle,
  projectBadge,
  onProjectTitleClick,
  transportSlot,
  autoSaveSlot,
  macTrafficLightsInset = false,
  onDragRegionDoubleClick,
  className,
}: DesktopMenuBarProps) {
  const t = useTranslation();
  const barRef = useRef<HTMLElement>(null);

  const handleMouseDown = useEventCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (e.buttons !== 1) return;
      const target = e.target as HTMLElement;
      if (
        target.closest(
          "button, a, input, select, [data-base-ui-portal]",
        )
      ) {
        return;
      }
      const tauri = (
        window as unknown as { __TAURI_INTERNALS__?: TauriInternals }
      ).__TAURI_INTERNALS__;
      if (tauri && !target.hasAttribute("data-tauri-drag-region")) {
        void tauri.invoke(
          e.detail === 2
            ? "plugin:window|internal_toggle_maximize"
            : "plugin:window|start_dragging",
        );
      }
    },
  );

  const handleDoubleClick = useEventCallback(
    (e: React.MouseEvent<HTMLElement>) => {
      if (
        onDragRegionDoubleClick &&
        (e.target === e.currentTarget ||
          (e.target as HTMLElement).hasAttribute("data-tauri-drag-region"))
      ) {
        onDragRegionDoubleClick();
      }
    },
  );

  return (
    <header
      ref={barRef}
      data-tauri-drag-region
      onMouseDown={handleMouseDown}
      onDoubleClick={handleDoubleClick}
      className={cn(
        "relative z-40 flex h-10 w-full items-center gap-2 border-b border-studio-border bg-studio-sidebar px-3 text-xs text-studio-fg select-none shrink-0",
        macTrafficLightsInset && "pl-[86px]",
        className,
      )}
    >
      {/* Left: Menus */}
      <div
        data-tauri-drag-region
        className="flex items-center gap-1 min-w-0"
      >
        <Menubar.Root data-tauri-drag-region aria-label={t('parts.applicationMenu')}>
          {menus.map((group) => (
            // The colors of the theme are set on an element around the bar, so the menu has to open inside it.
            <Menubar.Menu
              key={group.id}
              trigger={group.iconUrl === undefined ? group.label : <img src={group.iconUrl} alt={group.label} className="size-4.5 rounded-full ring-1 ring-studio-border-strong" />}
              container={barRef}
            >
              {group.items.map((item, idx) =>
                item.type === "separator" ? (
                  <Menubar.Separator key={item.id ?? `sep-${idx}`} />
                ) : (
                  <Menubar.Item
                    key={item.id}
                    icon={item.icon}
                    shortcut={item.shortcut}
                    checked={item.checked}
                    disabled={item.disabled}
                    danger={item.danger}
                    onClick={item.onSelect}
                  >
                    {item.label}
                  </Menubar.Item>
                ),
              )}
            </Menubar.Menu>
          ))}
        </Menubar.Root>
      </div>

      {/* Left flexible drag spacer */}
      <div data-tauri-drag-region className="flex-1 h-full min-w-2" />

      {/* Center: Transport Bar Slot */}
      {transportSlot && (
        <div
          data-tauri-drag-region
          className="flex items-center justify-center shrink-0"
        >
          {transportSlot}
        </div>
      )}

      {/* Right flexible drag spacer */}
      <div data-tauri-drag-region className="flex-1 h-full min-w-2" />

      {/* Right: Project Title + AutoSaveRing */}
      <div
        data-tauri-drag-region
        className="flex items-center gap-2 shrink-0"
      >
        {projectTitle &&
          (onProjectTitleClick ? (
            <button
              type="button"
              onClick={onProjectTitleClick}
              className="flex items-center gap-1.5 max-w-52 rounded-md px-2 py-1 text-xs text-studio-secondary hover:bg-studio-subtle hover:text-studio-fg transition-colors cursor-pointer"
            >
              <span className="truncate font-medium">{projectTitle}</span>
              {projectBadge}
            </button>
          ) : (
            <div
              data-tauri-drag-region
              className="flex items-center gap-1.5 max-w-52 px-1 text-xs text-studio-secondary"
            >
              <span data-tauri-drag-region className="truncate font-medium">
                {projectTitle}
              </span>
              {projectBadge}
            </div>
          ))}

        {autoSaveSlot}
      </div>
    </header>
  );
}

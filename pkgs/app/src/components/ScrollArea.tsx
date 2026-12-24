import { ScrollArea as BaseScrollArea } from "@base-ui/react/scroll-area";
import type { ReactNode } from "react";
import { cn } from "../utils/cn.ts";

export type ScrollAreaProps = {
  className?: string;
  children: ReactNode;
};

/** Scrolls its content both ways, with bars that show only while the pointer is over it or it scrolls. */
export function ScrollArea({ className, children }: ScrollAreaProps) {
  return (
    <BaseScrollArea.Root className={cn("min-h-0 min-w-0 overflow-hidden", className)}>
      <BaseScrollArea.Viewport className="h-full w-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-studio-accent/50">
        <BaseScrollArea.Content>{children}</BaseScrollArea.Content>
      </BaseScrollArea.Viewport>
      <ScrollBar orientation="vertical" />
      <ScrollBar orientation="horizontal" />
      <BaseScrollArea.Corner />
    </BaseScrollArea.Root>
  );
}

function ScrollBar({ orientation }: { orientation: "vertical" | "horizontal" }) {
  return (
    <BaseScrollArea.Scrollbar
      orientation={orientation}
      className={cn(
        "flex rounded-full p-px opacity-0 transition-opacity data-hovering:opacity-100 data-scrolling:opacity-100",
        orientation === "vertical" ? "w-2" : "h-2",
      )}
    >
      <BaseScrollArea.Thumb
        className={cn(
          "rounded-full bg-(--studio-scrollbar) hover:bg-(--studio-scrollbar-hover)",
          orientation === "vertical" ? "w-full" : "h-full",
        )}
      />
    </BaseScrollArea.Scrollbar>
  );
}

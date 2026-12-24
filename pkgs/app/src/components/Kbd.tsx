import type { HTMLAttributes } from "react";
import { cn } from "../utils/cn.ts";

export type KbdProps = HTMLAttributes<HTMLElement> & {
  /** Optional array of key labels rendered as separate keycaps (e.g. ["⌘", "S"]). */
  keys?: readonly string[];
};

const KEYCAP_CLASSES =
  "inline-flex h-4.5 min-w-4.5 items-center justify-center rounded border border-studio-border bg-studio-subtle px-1 font-mono text-[11px] leading-none text-studio-secondary shadow-2xs select-none";

export function Kbd({ className, keys, children, ...props }: KbdProps) {
  if (keys && keys.length > 0) {
    return (
      <span className={cn("inline-flex items-center gap-0.5", className)}>
        {keys.map((key, index) => (
          <kbd key={`${key}-${index}`} className={KEYCAP_CLASSES}>
            {key}
          </kbd>
        ))}
      </span>
    );
  }

  return (
    <kbd className={cn(KEYCAP_CLASSES, className)} {...props}>
      {children}
    </kbd>
  );
}

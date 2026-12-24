import { Separator as BaseSeparator } from "@base-ui/react/separator";
import { cn } from "../utils/cn.ts";

export type SeparatorProps = Omit<BaseSeparator.Props, "className"> & { className?: string };

export function Separator({ className, ...props }: SeparatorProps) {
  return (
    <BaseSeparator
      className={cn(
        "shrink-0 bg-studio-border data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full",
        "data-[orientation=vertical]:h-full data-[orientation=vertical]:w-px data-[orientation=vertical]:self-stretch",
        className,
      )}
      {...props}
    />
  );
}

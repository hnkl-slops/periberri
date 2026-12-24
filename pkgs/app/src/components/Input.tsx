import { Input as BaseInput } from "@base-ui/react/input";
import { X } from "lucide-react";
import type { ReactNode } from "react";
import { tv, type VariantProps } from "tailwind-variants";
import { cn } from "../utils/cn.ts";
import { useTranslation } from "../locales/index.ts";

const inputVariants = tv({
  slots: {
    root: [
      "flex items-center rounded-md border border-studio-border bg-studio-input transition-colors",
      "hover:border-studio-border-strong",
      "focus-within:border-studio-fg focus-within:ring-1 focus-within:ring-studio-fg/20",
    ],
    input: [
      "w-full min-w-0 bg-transparent text-studio-fg placeholder:text-studio-muted outline-none",
      "disabled:pointer-events-none disabled:opacity-45",
    ],
    affix: "shrink-0 flex items-center text-studio-muted select-none",
    unit: "shrink-0 border-l border-studio-border text-studio-muted select-none font-mono",
  },
  variants: {
    size: {
      xs: {
        root: "h-6",
        input: "px-2 text-xs",
        affix: "px-1.5 text-xs",
        unit: "px-1.5 text-[11px]",
      },
      sm: {
        root: "h-7",
        input: "px-2.5 text-xs",
        affix: "px-2 text-xs",
        unit: "px-2 text-xs",
      },
      md: {
        root: "h-8",
        input: "px-3 text-[13px]",
        affix: "px-2 text-xs",
        unit: "px-2 text-xs",
      },
    },
    invalid: {
      true: {
        root: "border-studio-danger focus-within:border-studio-danger focus-within:ring-studio-danger/25",
      },
    },
    disabled: {
      true: {
        root: "opacity-50 pointer-events-none",
      },
    },
  },
  defaultVariants: {
    size: "sm",
  },
});

export type InputProps = Omit<BaseInput.Props, "size" | "prefix" | "className"> &
  Omit<VariantProps<typeof inputVariants>, "disabled"> & {
    className?: string;
    leftIcon?: ReactNode;
    prefix?: ReactNode;
    unit?: string;
    clearable?: boolean;
    onClear?: () => void;
    wrapperClassName?: string;
  };

export function Input({
  className,
  wrapperClassName,
  size = "sm",
  invalid = false,
  disabled = false,
  leftIcon,
  prefix,
  unit,
  clearable = false,
  onClear,
  value,
  onFocus,
  type,
  ...props
}: InputProps) {
  const t = useTranslation();
  const styles = inputVariants({ size, invalid, disabled });
  const showClear =
    clearable && typeof value === "string" && value.length > 0 && !disabled;

  return (
    <div className={cn(styles.root(), wrapperClassName)}>
      {(leftIcon || prefix) && (
        <span className={styles.affix()}>
          {leftIcon}
          {prefix}
        </span>
      )}
      <BaseInput
        type={type}
        disabled={disabled}
        value={value}
        aria-invalid={invalid || undefined}
        onFocus={(e) => {
          if (type === "number") e.currentTarget.select();
          onFocus?.(e);
        }}
        className={cn(
          styles.input(),
          Boolean(leftIcon || prefix) && "pl-0",
          className,
        )}
        {...props}
      />
      {showClear && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={t('parts.clearInput')}
          onClick={onClear}
          className="px-1.5 text-studio-muted hover:text-studio-fg transition-colors cursor-pointer"
        >
          <X className="size-3" />
        </button>
      )}
      {unit && <span className={styles.unit()}>{unit}</span>}
    </div>
  );
}

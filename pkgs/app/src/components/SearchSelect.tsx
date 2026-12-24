import { Combobox } from "@base-ui/react/combobox";
import { Check, ChevronDown, Search } from "lucide-react";
import { type CSSProperties, type ReactNode, useMemo, useState } from "react";
import { cn } from "../utils/cn.ts";
import { searchOptions } from "../utils/searchOptions.ts";
import { selectClassNames, type SelectOption, type SelectProps } from "./Select.tsx";
import { useTranslation } from "../locales/index.ts";

/** Rows in the list at once. A scene can offer thousands of options, and drawing them all makes opening slow. */
const MAX_ROWS = 100;

export type SearchSelectOption<T extends string = string> = SelectOption<T> & {
  /** Shown before the label. */
  icon?: ReactNode;
  /** How the label looks in the list. */
  style?: CSSProperties;
  /** Shown after the label in the list. */
  note?: string;
};

export type SearchSelectProps<T extends string = string> = Omit<SelectProps<T>, "options"> & {
  options: readonly SearchSelectOption<T>[];
  /** Shown while no option has the value. */
  placeholder?: string;
  onOpen?: () => void;
  /** Lets a text that no option has be chosen, under the label this gives it. `null` refuses the text. */
  labelNew?: (text: T) => string | null;
  /** Shown in the search field while it is empty. */
  searchPlaceholder?: string;
  "aria-describedby"?: string;
};

/** A `Select` for long lists, with a field that searches the options. */
export function SearchSelect<T extends string = string>({
  value,
  onChange,
  options,
  size = "sm",
  className,
  placeholder,
  onOpen,
  labelNew,
  searchPlaceholder,
  "aria-label": ariaLabel,
  "aria-describedby": ariaDescribedBy,
}: SearchSelectProps<T>) {
  const t = useTranslation();
  const [query, setQuery] = useState("");
  const matches = useMemo(() => searchOptions(options, query), [options, query]);
  const typed = query.trim() as T;
  const isListed = typed === "" || options.some(({ label }) => label.toLowerCase() === typed.toLowerCase());
  const newLabel = isListed ? null : (labelNew?.(typed) ?? null);
  const hiddenCount = matches.length - MAX_ROWS;
  const selected = options.find((option) => option.value === value) ?? null;

  return (
    <Combobox.Root<SearchSelectOption<T>>
      items={options}
      filteredItems={[...matches.slice(0, MAX_ROWS), ...(newLabel === null ? [] : [{ value: typed, label: newLabel }])]}
      value={selected}
      isItemEqualToValue={(a, b) => a.value === b.value}
      onValueChange={(next) => {
        if (next) onChange(next.value);
      }}
      inputValue={query}
      onInputValueChange={setQuery}
      onOpenChange={(open) => {
        if (open) onOpen?.();
      }}
      autoHighlight
    >
      <Combobox.Trigger
        aria-label={ariaLabel}
        aria-describedby={ariaDescribedBy}
        className={cn(selectClassNames.trigger(size), className)}
      >
        {selected?.icon}
        <span className="min-w-0 flex-1 truncate">
          {selected ? <Combobox.Value /> : placeholder}
        </span>
        <Combobox.Icon className={selectClassNames.icon}>
          <ChevronDown className="size-3.5" />
        </Combobox.Icon>
      </Combobox.Trigger>

      <Combobox.Portal>
        <Combobox.Positioner align="start" sideOffset={4} className="z-50 outline-none">
          <Combobox.Popup
            aria-label={ariaLabel}
            className={cn(selectClassNames.popup, "flex max-h-[min(var(--available-height),18rem)] flex-col")}
          >
            <div className="flex shrink-0 items-center gap-2 border-b border-studio-border px-3">
              <Search className="size-3 shrink-0 text-studio-muted" />
              <Combobox.Input
                placeholder={searchPlaceholder ?? t('parts.search')}
                className="h-8 w-full min-w-0 bg-transparent text-xs text-studio-fg outline-none placeholder:text-studio-muted"
              />
            </div>
            <Combobox.Empty className="px-3 py-2 text-xs text-studio-muted empty:hidden">{t('parts.noMatch')}</Combobox.Empty>
            <Combobox.List className="min-h-0 overflow-y-auto overscroll-contain p-1 data-empty:hidden">
              {(option: SearchSelectOption<T>) => (
                <Combobox.Item key={option.value} value={option} className={selectClassNames.item}>
                  {option.icon}
                  <span className="min-w-0 flex-1 truncate" style={option.style}>
                    {option.label}
                  </span>
                  {option.note !== undefined && <span className="shrink-0 text-[11px] text-studio-muted">{option.note}</span>}
                  <Combobox.ItemIndicator>
                    <Check className="size-3.5 shrink-0 text-studio-accent-ink" />
                  </Combobox.ItemIndicator>
                </Combobox.Item>
              )}
            </Combobox.List>
            {hiddenCount > 0 && (
              <div className="shrink-0 border-t border-studio-border px-3 py-1.5 text-[11px] text-studio-muted">
                {t('parts.more', { count: hiddenCount })}
              </div>
            )}
          </Combobox.Popup>
        </Combobox.Positioner>
      </Combobox.Portal>
    </Combobox.Root>
  );
}

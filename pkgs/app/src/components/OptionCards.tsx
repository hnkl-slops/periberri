import { useId, type ReactNode } from 'react';

/** A choice between a few options that each need a sentence or a `picture`. */
export function OptionCards<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly { readonly value: T; readonly label: string; readonly description: string; readonly picture?: ReactNode }[];
  onChange: (value: T) => void;
}) {
  const name = useId();
  return (
    <fieldset className="grid grid-cols-1 gap-2 sm:grid-cols-2">
      <legend className="sr-only">{label}</legend>
      {options.map((option) => (
        <label
          key={option.value}
          className="flex cursor-pointer flex-col gap-2.5 rounded-md border border-studio-border px-3 py-2.5 transition-colors hover:bg-studio-subtle has-checked:border-studio-accent has-checked:bg-studio-accent-soft"
        >
          {option.picture}
          <span className="flex items-start gap-2.5 text-xs">
            <input
              type="radio"
              name={name}
              className="mt-0.5 accent-studio-accent-ink"
              checked={value === option.value}
              onChange={() => onChange(option.value)}
            />
            <span>
              <span className="block font-medium text-studio-fg">{option.label}</span>
              <span className="block leading-relaxed text-studio-secondary">{option.description}</span>
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

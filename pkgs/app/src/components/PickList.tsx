import { Code2, X } from 'lucide-react';
import { useTranslation } from '../locales/index.ts';
import { IconButton } from './IconButton.tsx';
import { SearchSelect } from './SearchSelect.tsx';

export interface PickListProps {
  label: string;
  value: readonly string[];
  /** What can be added. */
  options: readonly string[];
  onChange: (value: string[]) => void;
  /** Goes to the code of an item. */
  onOpenCode: (item: string) => void;
  hasCode: (item: string) => boolean;
  /** What is wrong with an item, or `null`. */
  problemOf: (item: string) => string | null;
  /** Called when the name of an item is pressed. Without it, names cannot be pressed. */
  onSelect?: (item: string) => void;
}

/** A list of names that are chosen from those the project has. */
export function PickList({ label, value, options, onChange, onOpenCode, hasCode, problemOf, onSelect }: PickListProps) {
  const t = useTranslation();
  const addable = options.filter((option) => !value.includes(option));
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-studio-secondary">{label}</span>
      {value.length > 0 && (
        <ul aria-label={label} className="flex flex-col rounded-md border border-studio-border">
          {value.map((item) => {
            const problem = problemOf(item);
            return (
              <li key={item} className="border-b border-studio-border py-0.5 pr-0.5 pl-2 text-xs last:border-b-0">
                <div className="flex items-center gap-0.5">
                  {onSelect ? (
                    <button
                      type="button"
                      onClick={() => onSelect(item)}
                      className="min-w-0 flex-1 cursor-pointer truncate text-left text-studio-fg hover:underline"
                    >
                      {item}
                    </button>
                  ) : (
                    <span className="min-w-0 flex-1 truncate text-studio-fg">{item}</span>
                  )}
                  <IconButton size="xs" label={t('pickList.openCode', { name: item })} disabled={!hasCode(item)} onClick={() => onOpenCode(item)}>
                    <Code2 />
                  </IconButton>
                  <IconButton
                    size="xs"
                    label={t('pickList.remove', { name: item })}
                    onClick={() => onChange(value.filter((other) => other !== item))}
                  >
                    <X />
                  </IconButton>
                </div>
                {problem !== null && <p className="pb-1 text-studio-warm">{problem}</p>}
              </li>
            );
          })}
        </ul>
      )}
      {addable.length > 0 && (
        <SearchSelect
          size="xs"
          aria-label={t('pickList.add', { list: label })}
          placeholder={t('pickList.addPlaceholder')}
          value=""
          options={addable.map((option) => ({ value: option, label: option }))}
          onChange={(option) => onChange([...value, option])}
        />
      )}
      {addable.length === 0 && value.length === 0 && <span className="text-xs text-studio-muted">{t('pickList.nothingToAdd')}</span>}
    </div>
  );
}

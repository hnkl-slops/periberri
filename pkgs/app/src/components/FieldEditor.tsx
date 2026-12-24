import type { VocabularyField } from '@periberri/builder/sceneVocabulary';
import type { SceneFieldValue } from '../state/sceneEditing.ts';
import { openFileInScriptEditor, studioStore } from '../state/studioStore.ts';
import { useTranslation } from '../locales/index.ts';
import { CodeField } from './CodeField.tsx';
import { ColorInput, isCssColor } from './ColorInput.tsx';
import { CommitInput } from './CommitInput.tsx';
import { NumberScrubInput } from './NumberScrubInput.tsx';
import { SearchSelect } from './SearchSelect.tsx';
import { Switch } from './Switch.tsx';

/** Edits a number, a switch, a choice, a color or a text, whichever `value` is, or the default of `field` without one. */
export function FieldEditor({
  label,
  value,
  field,
  step = field?.kind === 'entity' ? 1 : 0.1,
  onChange,
}: {
  label: string;
  value: unknown;
  field?: VocabularyField;
  /** How much one step of a drag on a number changes it. */
  step?: number;
  onChange: (value: SceneFieldValue) => void;
}) {
  const t = useTranslation();
  const current = value ?? field?.defaultValue;
  if (typeof current === 'boolean') {
    return (
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-studio-fg">{label}</span>
        <Switch checked={current} onCheckedChange={onChange} />
      </div>
    );
  }
  if (typeof current === 'number') {
    return (
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs text-studio-secondary">{label}</span>
        <NumberScrubInput
          className="w-28"
          value={current}
          min={field?.min}
          max={field?.max}
          step={step}
          onChange={onChange}
        />
      </div>
    );
  }
  if (typeof current === 'string' && field?.choices) {
    const place = field.choices.find((choice) => choice.value === current)?.place ?? field.place;
    return (
      <CodeField
        label={label}
        codeLabel={t('entity.openDefinition', { name: current || label })}
        onOpenCode={place ? () => openFileInScriptEditor(studioStore, place.path, place) : null}
      >
        <SearchSelect
          size="xs"
          className="w-full"
          aria-label={label}
          value={current}
          // A value that the code does not know is not among the options.
          placeholder={current}
          options={field.choices.map((choice) => ({ value: choice.value, label: choice.value || t('common.none') }))}
          onChange={onChange}
        />
      </CodeField>
    );
  }
  if (typeof current === 'string' && isCssColor(current)) {
    return <ColorInput size="xs" label={label} value={current} onChange={onChange} />;
  }
  if (typeof current === 'string') {
    const place = field?.place;
    const input = <CommitInput value={current} onCommit={onChange} aria-label={label} />;
    if (place) {
      return (
        <CodeField
          label={label}
          codeLabel={t('entity.openDefinition', { name: label })}
          onOpenCode={() => openFileInScriptEditor(studioStore, place.path, place)}
        >
          {input}
        </CodeField>
      );
    }
    return (
      <div className="flex flex-col gap-1">
        <span className="text-xs text-studio-secondary">{label}</span>
        {input}
      </div>
    );
  }
  return (
    <div className="flex items-center justify-between gap-2">
      <span className="text-xs text-studio-secondary">{label}</span>
      <span className="font-mono text-[11px] text-studio-muted">{JSON.stringify(current)}</span>
    </div>
  );
}

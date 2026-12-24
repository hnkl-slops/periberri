import { useTranslation } from '../locales/index.ts';
import { NumberScrubInput } from './NumberScrubInput.tsx';

/** Widths of the four edges of a box, in the order they are stored in. */
export type Insets = readonly [top: number, right: number, bottom: number, left: number];

const EDGES = ['top', 'right', 'bottom', 'left'] as const;

export function isInsets(value: unknown): value is Insets {
  return Array.isArray(value) && value.length === EDGES.length && value.every((edge) => typeof edge === 'number');
}

/** Edits the widths of the four edges of a box. */
export function InsetsField({ label, value, onChange }: { label: string; value: Insets; onChange: (value: Insets) => void }) {
  const t = useTranslation();
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-studio-secondary">{label}</span>
      <div className="grid grid-cols-2 gap-1">
        {EDGES.map((edge, index) => (
          <NumberScrubInput
            key={edge}
            label={t(`edge.${edge}`)}
            aria-label={`${label} ${t(`edge.${edge}`)}`}
            value={value[index]!}
            min={0}
            step={1}
            onChange={(next) => onChange(value.with(index, next) as unknown as Insets)}
          />
        ))}
      </div>
    </div>
  );
}

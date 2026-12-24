import { useEffect, useState } from 'react';
import { Input } from './Input.tsx';

export interface CommitInputProps {
  value: string;
  onCommit: (next: string) => void;
  placeholder?: string;
  list?: string;
  'aria-label'?: string;
}

/** Text field that applies its value on blur or Enter, so a half-typed value is never applied. Escape undoes the draft. */
export function CommitInput({ value, onCommit, ...rest }: CommitInputProps) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <Input
      size="xs"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== value) onCommit(draft);
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') setDraft(value);
      }}
      {...rest}
    />
  );
}

'use client';

import { type ChangeEvent } from 'react';

type TextFieldProps = {
  value: string | null;
  mode: 'display' | 'edit';
  onChange: (v: string) => void;
};

export function TextField({ value, mode, onChange }: TextFieldProps) {
  if (mode === 'display') {
    return (
      <span className="text-sm text-text truncate">
        {value || <span className="text-text-muted">—</span>}
      </span>
    );
  }

  return (
    <input
      type="text"
      value={value ?? ''}
      onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
      className="w-full rounded-md border border-border bg-surface px-2 py-1 text-sm text-text outline-none focus:border-accent"
    />
  );
}

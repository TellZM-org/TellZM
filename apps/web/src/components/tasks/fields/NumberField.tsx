'use client';

import { type ChangeEvent } from 'react';

type NumberFieldProps = {
  value: number | null;
  mode: 'display' | 'edit';
  onChange: (v: number) => void;
};

export function NumberField({ value, mode, onChange }: NumberFieldProps) {
  if (mode === 'display') {
    return (
      <span className="text-sm text-text tabular-nums">
        {value !== null && value !== undefined ? (
          value
        ) : (
          <span className="text-text-muted">—</span>
        )}
      </span>
    );
  }

  return (
    <input
      type="number"
      value={value ?? ''}
      onChange={(e: ChangeEvent<HTMLInputElement>) =>
        onChange(parseFloat(e.target.value) || 0)
      }
      className="w-full rounded-md border border-border bg-surface px-2 py-1 text-sm text-text outline-none focus:border-accent"
    />
  );
}

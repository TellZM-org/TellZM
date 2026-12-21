'use client';

import { type ChangeEvent } from 'react';

type DateFieldProps = {
  value: string | null;
  mode: 'display' | 'edit';
  onChange: (v: string) => void;
};

function formatDisplayDate(dateStr: string): string {
  try {
    const date = new Date(dateStr);
    return date.toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
    });
  } catch {
    return dateStr;
  }
}

export function DateField({ value, mode, onChange }: DateFieldProps) {
  if (mode === 'display') {
    return (
      <span className="text-sm text-text">
        {value ? (
          formatDisplayDate(value)
        ) : (
          <span className="text-text-muted">—</span>
        )}
      </span>
    );
  }

  return (
    <input
      type="date"
      value={value ?? ''}
      onChange={(e: ChangeEvent<HTMLInputElement>) => onChange(e.target.value)}
      className="w-full rounded-md border border-border bg-surface px-2 py-1 text-sm text-text outline-none focus:border-accent"
    />
  );
}

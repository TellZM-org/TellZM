'use client';

import { type ChangeEvent } from 'react';

type SelectOption = {
  key: string;
  label: string;
  color: string;
};

type SelectFieldProps = {
  value: string | null;
  mode: 'display' | 'edit';
  onChange: (v: string) => void;
  options: SelectOption[];
};

export function SelectField({ value, mode, onChange, options }: SelectFieldProps) {
  const selected = options.find((o) => o.key === value);

  if (mode === 'display') {
    if (!selected) {
      return <span className="text-sm text-text-muted">—</span>;
    }
    return (
      <span
        className="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium text-text"
        style={{ backgroundColor: `${selected.color}20`, border: `1px solid ${selected.color}40` }}
      >
        <span
          className="mr-1.5 h-2 w-2 rounded-full"
          style={{ backgroundColor: selected.color }}
        />
        {selected.label}
      </span>
    );
  }

  return (
    <select
      value={value ?? ''}
      onChange={(e: ChangeEvent<HTMLSelectElement>) => onChange(e.target.value)}
      className="w-full rounded-md border border-border bg-surface px-2 py-1 text-sm text-text outline-none focus:border-accent"
    >
      <option value="">Select...</option>
      {options.map((opt) => (
        <option key={opt.key} value={opt.key}>
          {opt.label}
        </option>
      ))}
    </select>
  );
}

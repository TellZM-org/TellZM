'use client';

import { type ChangeEvent } from 'react';

type Member = {
  userId: string;
  name: string | null;
};

type PersonFieldProps = {
  value: string | null;
  mode: 'display' | 'edit';
  onChange: (v: string) => void;
  members: Member[];
};

export function PersonField({ value, mode, onChange, members }: PersonFieldProps) {
  const selected = members.find((m) => m.userId === value);

  if (mode === 'display') {
    if (!selected) {
      // A guest's list of people does not hold everybody (spec 086).
      return <span className="text-sm text-text-muted">{value ? 'Somebody' : '—'}</span>;
    }
    return (
      <div className="flex items-center gap-1.5">
        <span className="flex h-5 w-5 items-center justify-center rounded-full bg-accent text-[10px] font-medium text-text">
          {(selected.name ?? 'U').charAt(0).toUpperCase()}
        </span>
        <span className="text-sm text-text">{selected.name ?? 'Unknown'}</span>
      </div>
    );
  }

  return (
    <select
      value={value ?? ''}
      onChange={(e: ChangeEvent<HTMLSelectElement>) => onChange(e.target.value)}
      className="w-full rounded-md border border-border bg-surface px-2 py-1 text-sm text-text outline-none focus:border-accent"
    >
      <option value="">Unassigned</option>
      {members.map((m) => (
        <option key={m.userId} value={m.userId}>
          {m.name ?? 'Unknown'}
        </option>
      ))}
    </select>
  );
}

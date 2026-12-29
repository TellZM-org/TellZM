'use client';

import { personName } from "../../lib/person-name";
import { useState, useRef, useEffect } from 'react';
import { Search, Filter, X, Check, ChevronDown } from 'lucide-react';
import { STATUS_COLUMNS, PRIORITY_COLUMNS } from '../../lib/group-by';

export type ListFilterState = {
  search: string;
  statuses: string[];
  priorities: string[];
  assignees: string[];
  tags: string[];
};

export const emptyFilterState: ListFilterState = {
  search: '',
  statuses: [],
  priorities: [],
  assignees: [],
  tags: [],
};

type Member = {
  userId: string;
  user: { id: string; name: string | null; email: string };
};

type Tag = {
  id: string;
  name: string;
  color: string;
};

type ListFiltersProps = {
  filters: ListFilterState;
  onChange: (filters: ListFilterState) => void;
  members: Member[];
  tags: Tag[];
};

type MultiOption = { value: string; label: string; color?: string };

function MultiSelect({
  label,
  options,
  selected,
  onChange,
}: {
  label: string;
  options: MultiOption[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const toggle = (value: string) => {
    if (selected.includes(value)) {
      onChange(selected.filter((v) => v !== value));
    } else {
      onChange([...selected, value]);
    }
  };

  const count = selected.length;

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-md border transition-colors ${
          count > 0
            ? 'bg-accent/10 border-accent/40 text-text'
            : 'bg-surface border-border text-text-muted hover:text-text hover:bg-surface-2'
        }`}
      >
        <span>{label}</span>
        {count > 0 && (
          <span className="flex items-center justify-center h-4 min-w-[16px] px-1 rounded-full bg-accent text-[10px] font-medium text-white">
            {count}
          </span>
        )}
        <ChevronDown size={12} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="absolute top-full left-0 mt-1 min-w-[180px] bg-surface border border-border rounded-lg shadow-lg z-50 py-1 max-h-64 overflow-y-auto">
          {options.length === 0 ? (
            <div className="px-3 py-2 text-xs text-text-muted">No options</div>
          ) : (
            options.map((opt) => {
              const isSel = selected.includes(opt.value);
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => toggle(opt.value)}
                  className="flex items-center gap-2 w-full px-3 py-1.5 text-xs text-left text-text hover:bg-surface-2 transition-colors"
                >
                  <span
                    className={`flex items-center justify-center h-3.5 w-3.5 rounded border ${
                      isSel ? 'bg-accent border-accent' : 'border-border'
                    }`}
                  >
                    {isSel && <Check size={10} className="text-white" />}
                  </span>
                  {opt.color && (
                    <span
                      className="h-2 w-2 rounded-full shrink-0"
                      style={{ backgroundColor: opt.color }}
                    />
                  )}
                  <span className="truncate">{opt.label}</span>
                </button>
              );
            })
          )}
          {count > 0 && (
            <>
              <div className="my-1 border-t border-border" />
              <button
                type="button"
                onClick={() => onChange([])}
                className="flex items-center gap-2 w-full px-3 py-1.5 text-xs text-text-muted hover:bg-surface-2 transition-colors"
              >
                <X size={12} />
                Clear
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function ListFilters({ filters, onChange, members, tags }: ListFiltersProps) {
  const hasActive =
    filters.search.length > 0 ||
    filters.statuses.length > 0 ||
    filters.priorities.length > 0 ||
    filters.assignees.length > 0 ||
    filters.tags.length > 0;

  const statusOptions: MultiOption[] = STATUS_COLUMNS.map((s) => ({
    value: s.key,
    label: s.label,
    color: s.color,
  }));

  const priorityOptions: MultiOption[] = PRIORITY_COLUMNS.map((p) => ({
    value: p.key,
    label: p.label,
    color: p.color,
  }));

  const assigneeOptions: MultiOption[] = [
    { value: '_unassigned', label: 'Unassigned' },
    ...members.map((m) => ({
      value: m.userId,
      label: personName(m.user),
    })),
  ];

  const tagOptions: MultiOption[] = tags.map((t) => ({
    value: t.id,
    label: t.name,
    color: t.color,
  }));

  return (
    <div className="flex items-center gap-2 flex-wrap">
      <div className="relative flex items-center">
        <Search
          size={12}
          className="absolute left-2.5 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none"
        />
        <input
          type="text"
          value={filters.search}
          onChange={(e) => onChange({ ...filters, search: e.target.value })}
          placeholder="Search tasks..."
          className="pl-7 pr-2 py-1.5 text-xs bg-surface border border-border rounded-md text-text placeholder:text-text-muted outline-none focus:border-accent w-48"
        />
      </div>

      <MultiSelect
        label="Status"
        options={statusOptions}
        selected={filters.statuses}
        onChange={(v) => onChange({ ...filters, statuses: v })}
      />
      <MultiSelect
        label="Priority"
        options={priorityOptions}
        selected={filters.priorities}
        onChange={(v) => onChange({ ...filters, priorities: v })}
      />
      <MultiSelect
        label="Assignee"
        options={assigneeOptions}
        selected={filters.assignees}
        onChange={(v) => onChange({ ...filters, assignees: v })}
      />
      <MultiSelect
        label="Tags"
        options={tagOptions}
        selected={filters.tags}
        onChange={(v) => onChange({ ...filters, tags: v })}
      />

      {hasActive && (
        <button
          type="button"
          onClick={() => onChange(emptyFilterState)}
          className="flex items-center gap-1 px-2 py-1.5 text-xs text-text-muted hover:text-text transition-colors"
        >
          <Filter size={12} />
          Clear filters
        </button>
      )}
    </div>
  );
}

'use client';

import { useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import {
  X,
  Filter,
  AlertTriangle,
  CircleDot,
  User,
  Tag,
} from 'lucide-react';
import { STATUS_COLUMNS, PRIORITY_COLUMNS } from '../../lib/group-by';

type FilterBarProps = {
  filters: Record<string, unknown>;
  onSetFilter: (key: string, value: unknown) => void;
  onRemoveFilter: (key: string) => void;
  onClearAll: () => void;
};

const PRIORITY_OPTIONS = PRIORITY_COLUMNS.map((p) => p.key);
const STATUS_OPTIONS = STATUS_COLUMNS.map((s) => s.key);
const STATUS_LABEL: Record<string, string> = Object.fromEntries(STATUS_COLUMNS.map((s) => [s.key, s.label]));
const PRIORITY_LABEL: Record<string, string> = Object.fromEntries(PRIORITY_COLUMNS.map((p) => [p.key, p.label]));

function FilterDropdown({
  label,
  icon: Icon,
  options,
  optionLabel,
  value,
  onSelect,
}: {
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  options: readonly string[];
  optionLabel?: (key: string) => string;
  value: string | null;
  onSelect: (v: string) => void;
}) {
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
            value
              ? 'bg-accent/10 text-accent border border-accent/30'
              : 'text-text-muted hover:bg-surface-2 hover:text-text border border-transparent'
          }`}
        >
          <Icon className="h-3.5 w-3.5" />
          {label}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          className="z-50 w-40 rounded-lg border border-border bg-surface p-1 shadow-xl"
          sideOffset={4}
          align="start"
        >
          {options.map((opt) => (
            <button
              key={opt}
              onClick={() => onSelect(opt)}
              className={`flex w-full items-center rounded-md px-2 py-1.5 text-sm transition-colors ${
                value === opt
                  ? 'bg-accent/10 text-accent'
                  : 'text-text hover:bg-surface-2'
              }`}
            >
              {optionLabel ? optionLabel(opt) : opt}
            </button>
          ))}
          <Popover.Arrow className="fill-border" />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function FilterBar({
  filters,
  onSetFilter,
  onRemoveFilter,
  onClearAll,
}: FilterBarProps) {
  const [showAssigneeInput, setShowAssigneeInput] = useState(false);
  const [assigneeSearch, setAssigneeSearch] = useState('');

  const activeFilterCount = Object.keys(filters).length;

  if (activeFilterCount === 0) {
    return null;
  }

  return (
    <div className="flex items-center gap-2 border-b border-border bg-surface px-4 py-2">
      <Filter className="h-3.5 w-3.5 text-text-muted" />

      {/* Filter buttons */}
      <FilterDropdown
        label="Priority"
        icon={AlertTriangle}
        options={PRIORITY_OPTIONS}
        optionLabel={(k) => PRIORITY_LABEL[k] ?? k}
        value={(filters.priority as string) ?? null}
        onSelect={(v) => onSetFilter('priority', v)}
      />

      <FilterDropdown
        label="Status"
        icon={CircleDot}
        options={STATUS_OPTIONS}
        optionLabel={(k) => STATUS_LABEL[k] ?? k}
        value={(filters.status as string) ?? null}
        onSelect={(v) => onSetFilter('status', v)}
      />

      <button
        onClick={() => setShowAssigneeInput(!showAssigneeInput)}
        className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
          filters.assignee
            ? 'bg-accent/10 text-accent border border-accent/30'
            : 'text-text-muted hover:bg-surface-2 hover:text-text border border-transparent'
        }`}
      >
        <User className="h-3.5 w-3.5" />
        Assignee
      </button>

      {showAssigneeInput && (
        <input
          type="text"
          value={assigneeSearch}
          onChange={(e) => {
            setAssigneeSearch(e.target.value);
            onSetFilter('assignee', e.target.value);
          }}
          placeholder="Search..."
          className="w-28 rounded-md border border-border bg-bg px-2 py-1 text-xs text-text outline-none focus:border-accent"
          autoFocus
        />
      )}

      <button
        onClick={() => onSetFilter('tag', '')}
        className={`flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors ${
          filters.tag
            ? 'bg-accent/10 text-accent border border-accent/30'
            : 'text-text-muted hover:bg-surface-2 hover:text-text border border-transparent'
        }`}
      >
        <Tag className="h-3.5 w-3.5" />
        Tag
      </button>

      {/* Active filter chips */}
      <div className="ml-2 flex items-center gap-1.5">
        {Object.entries(filters).map(([key, value]) => (
          <span
            key={key}
            className="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-xs text-text"
          >
            <span className="text-text-muted">{key}:</span>
            {String(value)}
            <button
              onClick={() => onRemoveFilter(key)}
              className="ml-0.5 rounded-full p-0.5 hover:bg-border transition-colors"
            >
              <X className="h-2.5 w-2.5" />
            </button>
          </span>
        ))}
      </div>

      {activeFilterCount > 0 && (
        <button
          onClick={onClearAll}
          className="ml-auto text-xs text-text-muted hover:text-text transition-colors"
        >
          Clear all
        </button>
      )}
    </div>
  );
}

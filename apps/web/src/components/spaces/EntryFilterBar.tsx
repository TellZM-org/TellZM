"use client";

import { X, ChevronDown, Check } from "lucide-react";
import * as Popover from "@radix-ui/react-popover";
import type { BaseField, SpaceContentTypeDTO } from "@axon/shared-types";
import type { EntryFilterState } from "../../hooks/useEntryFilters";
import { EMPTY_FILTER_STATE } from "../../hooks/useEntryFilters";

type Props = {
  /** The space's fields. Every non-deleted select / multi-select with options
   *  becomes its own filter, labelled by its real name — so a filter never
   *  targets a different field than the one it's named for. `user` (assignee)
   *  fields become a member filter; `date`/`datetime` fields become a range. */
  fields: BaseField[];
  contentTypes: SpaceContentTypeDTO[];
  /** Workspace members, for the assignee (user-field) filter options. */
  members?: Array<{ id: string; label: string }>;
  state: EntryFilterState;
  onChange: (next: EntryFilterState) => void;
};

function optionsOf(field: BaseField): Array<{ id: string; label: string }> {
  if (field.config.type !== "select" && field.config.type !== "multi_select") return [];
  return field.config.options.map((o) => ({ id: o.id, label: o.label }));
}

function DateRangeFilter({
  label, value, onChange,
}: {
  label: string;
  value: { from?: string; to?: string };
  onChange: (next: { from?: string; to?: string }) => void;
}) {
  const active = !!(value.from || value.to);
  const preview = !active
    ? "Any"
    : value.from && value.to
      ? `${value.from} → ${value.to}`
      : value.from
        ? `≥ ${value.from}`
        : `≤ ${value.to}`;
  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={`flex items-center gap-1.5 px-2 py-1 text-xs rounded border transition-colors ${
            active
              ? "border-accent/50 text-text bg-accent/5"
              : "border-border text-text-muted hover:text-text hover:bg-surface-2"
          }`}
        >
          <span className="text-text-muted">{label}:</span>
          <span className="max-w-[12rem] truncate">{preview}</span>
          <ChevronDown size={12} className="text-text-muted shrink-0" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          className="z-50 rounded-md border border-border bg-surface shadow-lg p-2 flex flex-col gap-2"
        >
          <label className="flex items-center gap-2 text-xs text-text-muted">
            <span className="w-10">From</span>
            <input
              type="date"
              value={value.from ?? ""}
              onChange={(e) => onChange({ ...value, from: e.target.value || undefined })}
              className="bg-bg border border-border rounded px-1.5 py-1 text-xs text-text"
            />
          </label>
          <label className="flex items-center gap-2 text-xs text-text-muted">
            <span className="w-10">To</span>
            <input
              type="date"
              value={value.to ?? ""}
              onChange={(e) => onChange({ ...value, to: e.target.value || undefined })}
              className="bg-bg border border-border rounded px-1.5 py-1 text-xs text-text"
            />
          </label>
          {active && (
            <button
              type="button"
              onClick={() => onChange({})}
              className="flex items-center gap-1 px-1 py-1 text-xs text-text-muted hover:text-text border-t border-border"
            >
              <X size={11} /> Clear {label.toLowerCase()}
            </button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

function MultiSelect({
  label, options, selected, onChange, negated, onNegatedChange,
}: {
  label: string;
  options: Array<{ id: string; label: string }>;
  selected: string[];
  onChange: (ids: string[]) => void;
  /** When provided, an "is / is not" toggle is shown for this filter. */
  negated?: boolean;
  onNegatedChange?: (next: boolean) => void;
}) {
  if (options.length === 0) return null;
  const toggle = (id: string) =>
    onChange(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);
  const count = selected.length;
  const negatable = !!onNegatedChange;
  // A short preview of the chosen labels (falls back to a count when it'd be long).
  const chosenLabels = options.filter((o) => selected.includes(o.id)).map((o) => o.label);
  const opWord = negated ? "not " : "";
  const preview =
    count === 0 ? "Any" : `${opWord}${chosenLabels.length <= 2 ? chosenLabels.join(", ") : `${count} selected`}`;

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          type="button"
          className={`flex items-center gap-1.5 px-2 py-1 text-xs rounded border transition-colors ${
            count > 0
              ? "border-accent/50 text-text bg-accent/5"
              : "border-border text-text-muted hover:text-text hover:bg-surface-2"
          }`}
        >
          <span className="text-text-muted">{label}:</span>
          <span className="max-w-[10rem] truncate">{preview}</span>
          <ChevronDown size={12} className="text-text-muted shrink-0" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          className="z-50 min-w-[180px] max-h-72 overflow-y-auto rounded-md border border-border bg-surface shadow-lg p-1"
        >
          {negatable && (
            <div className="flex items-center gap-1 p-1 mb-1 border-b border-border">
              {([["is", false], ["is not", true]] as const).map(([lbl, neg]) => (
                <button
                  key={lbl}
                  type="button"
                  onClick={() => onNegatedChange(neg)}
                  className={`flex-1 px-2 py-1 text-xs rounded transition-colors ${
                    !!negated === neg ? "bg-accent text-white" : "text-text-muted hover:bg-surface-2"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          )}
          {options.map((o) => {
            const on = selected.includes(o.id);
            return (
              <button
                key={o.id}
                type="button"
                onClick={() => toggle(o.id)}
                className="flex items-center gap-2 w-full px-2 py-1.5 text-xs text-left rounded hover:bg-surface-2 text-text"
              >
                <span
                  className={`w-3.5 h-3.5 rounded-sm border flex items-center justify-center shrink-0 ${
                    on ? "bg-accent border-accent" : "border-border"
                  }`}
                >
                  {on && <Check size={10} className="text-white" />}
                </span>
                <span className="truncate">{o.label}</span>
              </button>
            );
          })}
          {count > 0 && (
            <button
              type="button"
              onClick={() => onChange([])}
              className="flex items-center gap-1 w-full px-2 py-1.5 mt-1 text-xs text-text-muted hover:text-text border-t border-border"
            >
              <X size={11} /> Clear {label.toLowerCase()}
            </button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

export function EntryFilterBar({ fields, contentTypes, members = [], state, onChange }: Props) {
  const selectFields = fields.filter(
    (f) =>
      !f.deletedAt &&
      (f.config.type === "select" || f.config.type === "multi_select") &&
      f.config.options.length > 0,
  );
  const userFields = fields.filter((f) => !f.deletedAt && f.config.type === "user");
  const dateFields = fields.filter(
    (f) => !f.deletedAt && (f.config.type === "date" || f.config.type === "datetime"),
  );

  const fieldSelectedCount = Object.values(state.fields).reduce((n, ids) => n + ids.length, 0);
  const dateActiveCount = Object.values(state.dates ?? {}).filter((r) => r && (r.from || r.to)).length;
  const active = fieldSelectedCount + state.typeIds.length + dateActiveCount;

  return (
    <div className="flex items-center gap-3 flex-wrap px-6 py-2 border-b border-border bg-bg">
      {selectFields.map((f) => (
        <MultiSelect
          key={f.id}
          label={f.name}
          options={optionsOf(f)}
          selected={state.fields[f.id] ?? []}
          onChange={(ids) =>
            onChange({ ...state, fields: { ...state.fields, [f.id]: ids } })
          }
          negated={state.negate?.[f.id] ?? false}
          onNegatedChange={(neg) =>
            onChange({ ...state, negate: { ...(state.negate ?? {}), [f.id]: neg } })
          }
        />
      ))}
      {userFields.map((f) => (
        <MultiSelect
          key={f.id}
          label={f.name}
          options={members}
          selected={state.fields[f.id] ?? []}
          onChange={(ids) =>
            onChange({ ...state, fields: { ...state.fields, [f.id]: ids } })
          }
          negated={state.negate?.[f.id] ?? false}
          onNegatedChange={(neg) =>
            onChange({ ...state, negate: { ...(state.negate ?? {}), [f.id]: neg } })
          }
        />
      ))}
      {dateFields.map((f) => (
        <DateRangeFilter
          key={f.id}
          label={f.name}
          value={state.dates?.[f.id] ?? {}}
          onChange={(range) =>
            onChange({ ...state, dates: { ...(state.dates ?? {}), [f.id]: range } })
          }
        />
      ))}
      <MultiSelect
        label="Type"
        options={contentTypes.map((ct) => ({ id: ct.id, label: ct.name }))}
        selected={state.typeIds}
        onChange={(ids) => onChange({ ...state, typeIds: ids })}
      />
      {active > 0 && (
        <button
          type="button"
          onClick={() => onChange({ ...EMPTY_FILTER_STATE })}
          className="flex items-center gap-1 text-xs text-text-muted hover:text-text"
        >
          <X size={12} /> Clear {active}
        </button>
      )}
    </div>
  );
}

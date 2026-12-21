"use client";

import { X } from "lucide-react";
import type { RoutineListDTO } from "@axon/shared-types";
import {
  EMPTY_ROUTINE_FILTERS,
  RUN_OUTCOMES,
  isFilterActive,
  type RoutineFilterState,
} from "./routineFilterState";

/**
 * Filter controls for the routines list, plus the chips showing what is applied.
 *
 * Every control is a native input or button: they are keyboard-operable and
 * screen-reader labelled without extra work, which the project requires of all
 * UI and which a hand-rolled dropdown would have had to re-earn.
 */

const FREQUENCIES = ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"];
const PRIORITIES = ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"];
const DUE_OPTIONS = [
  { value: "", label: "Any time" },
  { value: "overdue", label: "Overdue" },
  { value: "today", label: "Due today" },
  { value: "week", label: "Due this week" },
];

const OUTCOME_LABELS: Record<string, string> = {
  completed: "Completed",
  missed: "Missed",
  skipped: "Skipped",
  in_progress: "In progress",
  pending: "Overdue (pending)",
  never_run: "Never run",
};

const humanise = (v: string) =>
  v.charAt(0) + v.slice(1).toLowerCase().replace(/_/g, " ");

/** A labelled multi-select. Native, so keyboard and screen readers work. */
function MultiSelect({
  label,
  values,
  options,
  selected,
  onChange,
  labelOf,
}: {
  label: string;
  values: string[];
  options: string[];
  selected: string[];
  onChange: (next: string[]) => void;
  labelOf?: (v: string) => string;
}) {
  return (
    <label className="flex items-center gap-1 text-xs text-text-muted">
      <span>{label}</span>
      <select
        multiple={false}
        value={selected[0] ?? ""}
        onChange={(e) => onChange(e.target.value ? [e.target.value] : [])}
        aria-label={label}
        className="px-2 py-1 text-xs bg-surface border border-border rounded text-text outline-none focus:border-accent/50"
      >
        <option value="">Any</option>
        {options.map((o) => (
          <option key={o} value={o}>
            {labelOf ? labelOf(o) : humanise(o)}
          </option>
        ))}
      </select>
    </label>
  );
}

export function RoutineFilterBar({
  state,
  onChange,
  routines,
  unknownValues = [],
}: {
  state: RoutineFilterState;
  onChange: (next: RoutineFilterState) => void;
  routines: RoutineListDTO[];
  /** Values named in the URL that no longer resolve (FR-013). */
  unknownValues?: string[];
}) {
  // Participants are drawn from the list itself, so the picker can only ever
  // offer people the viewer can already see.
  const people = new Map<string, string>();
  for (const r of routines) {
    for (const p of r.participants) people.set(p.userId, p.name ?? p.userId);
  }

  const set = (patch: Partial<RoutineFilterState>) => onChange({ ...state, ...patch });

  const chips: Array<{ key: string; label: string; clear: () => void }> = [];
  if (state.search.trim())
    chips.push({ key: "q", label: `"${state.search.trim()}"`, clear: () => set({ search: "" }) });
  for (const v of state.status)
    chips.push({ key: `s-${v}`, label: humanise(v), clear: () => set({ status: state.status.filter((x) => x !== v) }) });
  for (const v of state.frequency)
    chips.push({ key: `f-${v}`, label: humanise(v), clear: () => set({ frequency: state.frequency.filter((x) => x !== v) }) });
  for (const v of state.priority)
    chips.push({ key: `p-${v}`, label: humanise(v), clear: () => set({ priority: state.priority.filter((x) => x !== v) }) });
  for (const v of state.participants)
    chips.push({ key: `u-${v}`, label: people.get(v) ?? v, clear: () => set({ participants: state.participants.filter((x) => x !== v) }) });
  for (const v of state.runOutcome)
    chips.push({ key: `r-${v}`, label: OUTCOME_LABELS[v] ?? v, clear: () => set({ runOutcome: state.runOutcome.filter((x) => x !== v) }) });
  if (state.due)
    chips.push({ key: "due", label: DUE_OPTIONS.find((d) => d.value === state.due)?.label ?? state.due, clear: () => set({ due: "" }) });

  return (
    <div className="flex flex-col gap-2 px-6 py-2 border-b border-border bg-bg">
      <div className="flex items-center gap-2 flex-wrap">
        <label className="flex items-center gap-1">
          <span className="sr-only">Search routines by name</span>
          <input
            type="search"
            value={state.search}
            onChange={(e) => set({ search: e.target.value })}
            placeholder="Search routines…"
            aria-label="Search routines by name"
            className="px-2 py-1 text-xs bg-surface border border-border rounded text-text placeholder:text-text-muted outline-none focus:border-accent/50"
          />
        </label>

        <MultiSelect label="Status" values={state.status} options={["active", "paused"]} selected={state.status} onChange={(v) => set({ status: v })} />
        <MultiSelect label="Repeats" values={state.frequency} options={FREQUENCIES} selected={state.frequency} onChange={(v) => set({ frequency: v })} />
        <MultiSelect label="Priority" values={state.priority} options={PRIORITIES} selected={state.priority} onChange={(v) => set({ priority: v })} />
        <MultiSelect
          label="Last run"
          values={state.runOutcome}
          options={[...RUN_OUTCOMES]}
          selected={state.runOutcome}
          onChange={(v) => set({ runOutcome: v })}
          labelOf={(v) => OUTCOME_LABELS[v] ?? v}
        />

        <label className="flex items-center gap-1 text-xs text-text-muted">
          <span>Due</span>
          <select
            value={state.due}
            onChange={(e) => set({ due: e.target.value })}
            aria-label="Due"
            className="px-2 py-1 text-xs bg-surface border border-border rounded text-text outline-none focus:border-accent/50"
          >
            {DUE_OPTIONS.map((d) => (
              <option key={d.value} value={d.value}>{d.label}</option>
            ))}
          </select>
        </label>

        {people.size > 0 && (
          <label className="flex items-center gap-1 text-xs text-text-muted">
            <span>Participant</span>
            <select
              value={state.participants[0] ?? ""}
              onChange={(e) => set({ participants: e.target.value ? [e.target.value] : [] })}
              aria-label="Participant"
              className="px-2 py-1 text-xs bg-surface border border-border rounded text-text outline-none focus:border-accent/50"
            >
              <option value="">Anyone</option>
              {[...people].map(([id, name]) => (
                <option key={id} value={id}>{name}</option>
              ))}
            </select>
          </label>
        )}
      </div>

      {/* FR-013 — a link naming a value that no longer resolves must say so.
          Silently ignoring it returns an unfiltered list that is
          indistinguishable from a correctly filtered one. */}
      {unknownValues.length > 0 && (
        <p role="status" className="text-[11px] text-warning">
          {unknownValues.length === 1 ? "A filter refers" : "Some filters refer"} to something that is
          no longer available and {unknownValues.length === 1 ? "was" : "were"} not applied.
        </p>
      )}

      {chips.length > 0 && (
        <div className="flex items-center gap-1.5 flex-wrap">
          {chips.map((c) => (
            <span key={c.key} className="inline-flex items-center gap-1 pl-2 pr-1 py-0.5 text-[11px] rounded-full border border-border text-text-muted">
              {c.label}
              <button type="button" onClick={c.clear} aria-label={`Remove filter ${c.label}`} className="hover:text-text transition-colors">
                <X size={11} />
              </button>
            </span>
          ))}
          {isFilterActive(state) && (
            <button
              type="button"
              onClick={() => onChange(EMPTY_ROUTINE_FILTERS)}
              className="text-[11px] text-accent hover:text-accent-hover ml-1"
            >
              Clear all
            </button>
          )}
        </div>
      )}
    </div>
  );
}

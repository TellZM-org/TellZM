"use client";

import { useState } from "react";
import { Filter, RotateCcw } from "lucide-react";
import type { CalendarEntryKind } from "@axon/shared-types";
import { useMyCapabilities } from "../../hooks/useCapabilities";
import { useCalendarFilters } from "../../hooks/useCalendarFilters";

const SOURCE_LABELS: Record<CalendarEntryKind, string> = {
  task: "Tasks",
  project: "Projects",
  routine_run: "Routines",
  form_instance: "Form processes",
  page: "Scheduled pages",
  calendar_event: "Sub-calendar events",
};

const SOURCE_DOTS: Record<CalendarEntryKind, string> = {
  task: "#FB923C",
  project: "#7C6FF7",
  routine_run: "#34D399",
  form_instance: "#FBBF24",
  page: "#60A5FA",
  calendar_event: "#A78BFA",
};

const SOURCE_ORDER: CalendarEntryKind[] = [
  "task",
  "project",
  "routine_run",
  "form_instance",
  "page",
  "calendar_event",
];

/** What the server leaves out of the calendar without the right to see it. */
const SOURCE_RIGHTS: Partial<Record<CalendarEntryKind, string>> = { routine_run: "view_routines", form_instance: "view_processes" };

/**
 * Pop-over toggle panel: enable / disable each source kind. State is persisted
 * via UserPreference so the user's choice survives reloads.
 */
export function SourceFilterPanel({ workspaceId }: { workspaceId: string }) {
  const [open, setOpen] = useState(false);
  const { filters, toggleSource, resetFilters } = useCalendarFilters(workspaceId);
  const { isSuccess, hasCapability } = useMyCapabilities(workspaceId);
  const order = SOURCE_ORDER.filter((kind) => !isSuccess || SOURCE_RIGHTS[kind] === undefined || hasCapability(SOURCE_RIGHTS[kind]));
  const enabled = filters.sources.filter((kind) => order.includes(kind));
  const total = order.length;
  const active = enabled.length;
  const isFiltered = active < total || filters.hiddenSubCalendarIds.length > 0;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((p) => !p)}
        className={`flex items-center gap-1.5 px-2.5 py-1 rounded text-xs border transition-colors ${
          isFiltered
            ? "bg-[var(--color-accent)]/15 border-[var(--color-accent)] text-[var(--color-text)]"
            : "border-[var(--color-border)] text-[var(--color-text-muted)] hover:bg-[var(--color-surface)]"
        }`}
        title="Filter sources"
      >
        <Filter size={12} />
        <span>
          Filter
          {isFiltered ? ` (${active}/${total})` : ""}
        </span>
      </button>

      {open && (
        <>
          <div className="fixed inset-0 z-30" onClick={() => setOpen(false)} />
          <div className="absolute right-0 mt-2 z-40 w-64 bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg shadow-xl p-3">
            <div className="flex items-center justify-between mb-2">
              <div className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">
                Show on calendar
              </div>
              <button
                type="button"
                onClick={resetFilters}
                className="flex items-center gap-1 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
                title="Reset filters"
              >
                <RotateCcw size={11} />
                Reset
              </button>
            </div>

            <div className="flex flex-col gap-1">
              {order.map((kind) => {
                const on = enabled.includes(kind);
                return (
                  <label
                    key={kind}
                    className="flex items-center gap-2 px-2 py-1 rounded hover:bg-[var(--color-surface-2)] cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => toggleSource(kind)}
                      className="cursor-pointer"
                    />
                    <span
                      className="inline-block w-2.5 h-2.5 rounded-sm flex-shrink-0"
                      style={{ backgroundColor: SOURCE_DOTS[kind] }}
                    />
                    <span className="text-sm text-[var(--color-text)]">{SOURCE_LABELS[kind]}</span>
                  </label>
                );
              })}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

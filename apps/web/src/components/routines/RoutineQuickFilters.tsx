"use client";

import { NEEDS_ATTENTION_OUTCOMES } from "./applyRoutineFilters";
import { EMPTY_ROUTINE_FILTERS, type RoutineFilterState } from "./routineFilterState";

/**
 * One-click shorthands for the questions people actually open this page to ask.
 *
 * Each expands into the SAME filter state a user could assemble by hand, so a
 * quick filter and a manual selection can never disagree (FR-009). They are
 * shorthand, not a parallel mechanism.
 */

export type QuickFilterId = "mine" | "attention" | "today" | "paused";

export function quickFilterState(
  id: QuickFilterId,
  currentUserId: string | undefined,
): RoutineFilterState {
  switch (id) {
    case "mine":
      return {
        ...EMPTY_ROUTINE_FILTERS,
        participants: currentUserId ? [currentUserId] : [],
      };
    case "attention":
      return { ...EMPTY_ROUTINE_FILTERS, runOutcome: [...NEEDS_ATTENTION_OUTCOMES] };
    case "today":
      return { ...EMPTY_ROUTINE_FILTERS, due: "today" };
    case "paused":
      return { ...EMPTY_ROUTINE_FILTERS, status: ["paused"] };
  }
}

const QUICK: Array<{ id: QuickFilterId; label: string; title: string }> = [
  { id: "mine", label: "Mine", title: "Routines I take part in" },
  { id: "attention", label: "Needs attention", title: "Missed, skipped, or overdue" },
  { id: "today", label: "Due today", title: "Next run falls today" },
  { id: "paused", label: "Paused", title: "Paused routines" },
];

/** Is this quick filter the currently applied selection? Compared on value, so
 *  a hand-built selection lights the matching chip too. */
function isApplied(
  id: QuickFilterId,
  state: RoutineFilterState,
  currentUserId: string | undefined,
): boolean {
  return JSON.stringify(quickFilterState(id, currentUserId)) === JSON.stringify(state);
}

export function RoutineQuickFilters({
  state,
  onChange,
  currentUserId,
}: {
  state: RoutineFilterState;
  onChange: (next: RoutineFilterState) => void;
  currentUserId: string | undefined;
}) {
  return (
    <div className="flex items-center gap-1.5 flex-wrap" role="group" aria-label="Quick filters">
      {QUICK.map((q) => {
        const active = isApplied(q.id, state, currentUserId);
        const disabled = q.id === "mine" && !currentUserId;
        return (
          <button
            key={q.id}
            type="button"
            // Toggles: applying an already-applied quick filter clears it, so
            // the control that turned something on can also turn it off.
            onClick={() =>
              onChange(active ? EMPTY_ROUTINE_FILTERS : quickFilterState(q.id, currentUserId))
            }
            disabled={disabled}
            aria-pressed={active}
            title={q.title}
            className={`px-2 py-1 text-xs rounded-full border transition-colors disabled:opacity-40 ${
              active
                ? "bg-accent/10 text-accent border-accent/30"
                : "text-text-muted border-border hover:text-text hover:bg-surface-2"
            }`}
          >
            {q.label}
          </button>
        );
      })}
    </div>
  );
}

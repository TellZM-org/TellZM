import type { RoutineListDTO } from "@axon/shared-types";
import {
  outcomeOf,
  type RoutineFilterState,
  type RunOutcome,
} from "./routineFilterState";
import { isOverdueIn, isPendingPastDue, isTodayIn, isWithinWeekIn } from "./routineDates";

/**
 * Apply the filter selection to a routine list, and order the result.
 *
 * Pure and list-shaped on purpose: every dimension is a small addition here and
 * can be tested without rendering anything.
 *
 * Combination rule (FR-008): different dimensions intersect (AND); values
 * within one dimension union (OR). An empty dimension is inert — it excludes
 * nothing — so clearing every filter returns the full list rather than an empty
 * one.
 */

/** Outcomes that mean the routine did not get done (FR-005a). */
function needsAttention(routine: RoutineListDTO, timeZone: string): boolean {
  const outcome = outcomeOf(routine);
  if (outcome === "missed" || outcome === "skipped") return true;
  // The third case: still pending after its scheduled time. Without it the
  // filter is empty until the sweeper stamps MISSED, which only happens when
  // the next run is created.
  if (outcome === "pending") return isPendingPastDue(timeZone, routine.nextRunAt);
  return false;
}

export const NEEDS_ATTENTION_OUTCOMES: RunOutcome[] = ["missed", "skipped", "pending"];

function matchesDue(routine: RoutineListDTO, due: string, timeZone: string): boolean {
  switch (due) {
    case "overdue":
      return isOverdueIn(timeZone, routine.nextRunAt);
    case "today":
      return isTodayIn(timeZone, routine.nextRunAt);
    case "week":
      return isWithinWeekIn(timeZone, routine.nextRunAt);
    default:
      return true;
  }
}

export type ApplyResult = {
  /** Matching routines, ordered: active first, paused last. */
  items: RoutineListDTO[];
  /** Total matching — not the number displayed (FR-015). */
  total: number;
};

export function applyRoutineFilters(
  routines: RoutineListDTO[],
  filters: RoutineFilterState,
  options: { timeZone: string; currentUserId?: string },
): ApplyResult {
  const { timeZone } = options;
  const term = filters.search.trim().toLowerCase();

  const items = routines.filter((r) => {
    // FR-007 — case-insensitive substring on the name.
    if (term && !r.name.toLowerCase().includes(term)) return false;

    // FR-001 — active / paused.
    if (filters.status.length > 0) {
      const key = r.isActive ? "active" : "paused";
      if (!filters.status.includes(key)) return false;
    }

    // FR-002 / FR-003 — frequency and priority.
    if (filters.frequency.length > 0 && !filters.frequency.includes(r.frequency)) return false;
    if (filters.priority.length > 0 && !filters.priority.includes(r.priority)) return false;

    // FR-004 — participant. Matches if ANY participant is selected.
    if (filters.participants.length > 0) {
      const hit = r.participants.some((p) => filters.participants.includes(p.userId));
      if (!hit) return false;
    }

    // FR-005 / FR-005a — run outcome. "pending" selected means pending PAST its
    // scheduled time, so selecting it never surfaces work that is merely
    // upcoming.
    if (filters.runOutcome.length > 0) {
      const outcome = outcomeOf(r);
      const selected = filters.runOutcome.includes(outcome);
      if (!selected) return false;
      if (outcome === "pending" && !isPendingPastDue(timeZone, r.nextRunAt)) return false;
    }

    // FR-006 — next due.
    if (filters.due && !matchesDue(r, filters.due, timeZone)) return false;

    return true;
  });

  // FR-001a — paused sort last, in every result set. De-emphasis by position,
  // never by concealment: a default that hid them would be invisible, and a
  // user could not tell "filtered out" from "deleted".
  const ordered = [...items].sort((a, b) => {
    if (a.isActive !== b.isActive) return a.isActive ? -1 : 1;
    return 0;
  });

  return { items: ordered, total: ordered.length };
}

/** Does this routine need attention? Exported so the quick filter and any
 *  badge share one definition rather than drifting apart. */
export function routineNeedsAttention(routine: RoutineListDTO, timeZone: string): boolean {
  return needsAttention(routine, timeZone);
}

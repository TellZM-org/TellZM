import type { RoutineListDTO } from "@axon/shared-types";

/**
 * Filter selection for the routines list.
 *
 * A small named record rather than the generic `FilterTree` the space entries
 * use: routines have a fixed, known set of attributes, so a tree over six
 * columns is more machinery than the problem needs and would make the quick
 * filters harder to express, not easier.
 *
 * Every field is "empty means inert". An empty set never excludes anything, so
 * "no filters" and "every value selected" behave identically and clearing
 * returns the full list.
 */
export type RoutineFilterState = {
  search: string;
  /** "active" | "paused" */
  status: string[];
  frequency: string[];
  priority: string[];
  /** Participant user ids. */
  participants: string[];
  /** See RUN_OUTCOMES. */
  runOutcome: string[];
  /** "" | "overdue" | "today" | "week" */
  due: string;
};

export const EMPTY_ROUTINE_FILTERS: RoutineFilterState = {
  search: "",
  status: [],
  frequency: [],
  priority: [],
  participants: [],
  runOutcome: [],
  due: "",
};

/**
 * The six outcomes a routine's most recent run can present, per FR-005.
 *
 * `never_run` is the `lastRun === null` case — a routine that has not run yet
 * is not failing and must stay distinguishable from one that has.
 */
export const RUN_OUTCOMES = [
  "completed",
  "missed",
  "skipped",
  "in_progress",
  "pending",
  "never_run",
] as const;

export type RunOutcome = (typeof RUN_OUTCOMES)[number];

/** Map a stored `RoutineRunStatus` onto the outcome vocabulary above. */
export function outcomeOf(routine: RoutineListDTO): RunOutcome {
  const status = routine.lastRun?.status;
  if (!status) return "never_run";
  switch (status) {
    case "COMPLETED":
      return "completed";
    case "MISSED":
      return "missed";
    case "SKIPPED":
      return "skipped";
    case "IN_PROGRESS":
      return "in_progress";
    default:
      return "pending";
  }
}

export function isFilterActive(f: RoutineFilterState): boolean {
  return (
    f.search.trim() !== "" ||
    f.status.length > 0 ||
    f.frequency.length > 0 ||
    f.priority.length > 0 ||
    f.participants.length > 0 ||
    f.runOutcome.length > 0 ||
    f.due !== ""
  );
}

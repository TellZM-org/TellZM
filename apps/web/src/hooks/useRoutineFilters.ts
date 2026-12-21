"use client";

import { useCallback, useEffect, useState } from "react";
import {
  EMPTY_ROUTINE_FILTERS,
  RUN_OUTCOMES,
  type RoutineFilterState,
} from "../components/routines/routineFilterState";

/**
 * Routine filters, bound to the query string.
 *
 * The URL *is* the shareable contract (FR-011): a filtered view must survive a
 * reload and mean the same thing to whoever opens the link.
 *
 * Mirrors `useEntryFilters` — `history.replaceState` rather than the Next
 * router, so changing a filter neither remounts the page nor pushes a history
 * entry per keystroke — but the state is a small named record rather than a
 * `FilterTree`, because routines have a fixed attribute set.
 */

const KEYS = {
  search: "q",
  status: "status",
  frequency: "freq",
  priority: "priority",
  participants: "participant",
  runOutcome: "run",
  due: "due",
} as const;

/** Parameters this hook does not own. Preserved verbatim on every write so a
 *  filter change never drops someone else's query state. */
const OWNED = new Set<string>(Object.values(KEYS));

const DUE_VALUES = new Set(["overdue", "today", "week"]);
const STATUS_VALUES = new Set(["active", "paused"]);

export function decodeRoutineFilters(search: string): RoutineFilterState {
  const p = new URLSearchParams(search);
  const many = (k: string) => p.getAll(k).filter((v) => v !== "");
  const due = p.get(KEYS.due) ?? "";
  return {
    search: p.get(KEYS.search) ?? "",
    status: many(KEYS.status).filter((v) => STATUS_VALUES.has(v)),
    frequency: many(KEYS.frequency),
    priority: many(KEYS.priority),
    participants: many(KEYS.participants),
    runOutcome: many(KEYS.runOutcome).filter((v) =>
      (RUN_OUTCOMES as readonly string[]).includes(v),
    ),
    due: DUE_VALUES.has(due) ? due : "",
  };
}

export function encodeRoutineFilters(
  state: RoutineFilterState,
  existing = "",
): string {
  const out = new URLSearchParams();
  // Anything this hook does not own survives untouched.
  for (const [k, v] of new URLSearchParams(existing)) {
    if (!OWNED.has(k)) out.append(k, v);
  }
  if (state.search.trim()) out.set(KEYS.search, state.search.trim());
  for (const v of state.status) out.append(KEYS.status, v);
  for (const v of state.frequency) out.append(KEYS.frequency, v);
  for (const v of state.priority) out.append(KEYS.priority, v);
  for (const v of state.participants) out.append(KEYS.participants, v);
  for (const v of state.runOutcome) out.append(KEYS.runOutcome, v);
  if (state.due) out.set(KEYS.due, state.due);
  return out.toString();
}

/**
 * Values named in the URL that no longer resolve — a participant who has left,
 * for instance. Reported rather than dropped (FR-013): silently ignoring one
 * returns an unfiltered list that is indistinguishable from a correctly
 * filtered one.
 */
export function unknownFilterValues(
  state: RoutineFilterState,
  known: { participantIds: string[] },
): string[] {
  return state.participants.filter((id) => !known.participantIds.includes(id));
}

export function useRoutineFilters(): [
  RoutineFilterState,
  (next: RoutineFilterState) => void,
] {
  const [state, setState] = useState<RoutineFilterState>(() =>
    typeof window === "undefined"
      ? EMPTY_ROUTINE_FILTERS
      : decodeRoutineFilters(window.location.search),
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPop = () => setState(decodeRoutineFilters(window.location.search));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const update = useCallback((next: RoutineFilterState) => {
    setState(next);
    if (typeof window === "undefined") return;
    const qs = encodeRoutineFilters(next, window.location.search);
    window.history.replaceState(null, "", qs ? `?${qs}` : window.location.pathname);
  }, []);

  return [state, update];
}

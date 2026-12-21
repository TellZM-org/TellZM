"use client";

import { useCallback } from "react";
import {
  useUserPreference,
  useSetUserPreference,
} from "./useUserPreference";
import type {
  CalendarEntryKind,
  CalendarFilterPreference,
} from "@axon/shared-types";

const ALL_KINDS: CalendarEntryKind[] = [
  "task",
  "project",
  "routine_run",
  "form_instance",
  "page",
  "calendar_event",
];

const DEFAULTS: CalendarFilterPreference = {
  sources: ALL_KINDS,
  hiddenSubCalendarIds: [],
  viewMode: "month",
};

export function calendarFiltersKey(workspaceId: string): string {
  return `calendar.filters.${workspaceId}`;
}

/**
 * Reads + writes the per-user-per-workspace calendar filter preferences.
 * Default = all sources visible, no sub-calendars hidden, month view.
 */
export function useCalendarFilters(workspaceId: string) {
  const key = calendarFiltersKey(workspaceId);
  const { data, isLoading } = useUserPreference<CalendarFilterPreference>(workspaceId ? key : undefined);
  const setPref = useSetUserPreference();

  const value: CalendarFilterPreference = data ?? DEFAULTS;

  const setSources = useCallback(
    (sources: CalendarEntryKind[]) => {
      setPref.mutate({ key, value: { ...value, sources } });
    },
    [key, value, setPref],
  );

  const toggleSource = useCallback(
    (kind: CalendarEntryKind) => {
      const next = value.sources.includes(kind)
        ? value.sources.filter((k) => k !== kind)
        : [...value.sources, kind];
      setPref.mutate({ key, value: { ...value, sources: next } });
    },
    [key, value, setPref],
  );

  const toggleSubCalendarHidden = useCallback(
    (id: string) => {
      const next = value.hiddenSubCalendarIds.includes(id)
        ? value.hiddenSubCalendarIds.filter((x) => x !== id)
        : [...value.hiddenSubCalendarIds, id];
      // Manually toggling a calendar exits focus mode — strict semantics
      // are reserved for the explicit "Focus" affordance.
      setPref.mutate({
        key,
        value: { ...value, hiddenSubCalendarIds: next, subCalendarsStrict: false },
      });
    },
    [key, value, setPref],
  );

  /** Replace the entire hidden list. `strict` controls whether the resulting
   * filter narrows to "only entities with a membership in the visible set"
   * (true) or the default "hide-by-tag" semantic (false). The "Focus"
   * affordance sets strict=true; clearing focus sets strict=false. */
  const setHiddenSubCalendars = useCallback(
    (ids: string[], strict: boolean = false) => {
      setPref.mutate({
        key,
        value: { ...value, hiddenSubCalendarIds: ids, subCalendarsStrict: strict },
      });
    },
    [key, value, setPref],
  );

  const setViewMode = useCallback(
    (viewMode: CalendarFilterPreference["viewMode"]) => {
      setPref.mutate({ key, value: { ...value, viewMode } });
    },
    [key, value, setPref],
  );

  const resetFilters = useCallback(() => {
    setPref.mutate({ key, value: DEFAULTS });
  }, [key, setPref]);

  /** Generic axis setter — keeps the four multi-select filters in one helper.
   * Pass `[]` to clear an axis. */
  const setAxis = useCallback(
    (axis: "userIds" | "teamIds" | "projectIds" | "bucketIds", ids: string[]) => {
      setPref.mutate({ key, value: { ...value, [axis]: ids.length > 0 ? ids : undefined } });
    },
    [key, value, setPref],
  );

  return {
    filters: value,
    isLoading,
    setSources,
    toggleSource,
    toggleSubCalendarHidden,
    setHiddenSubCalendars,
    setAxis,
    setViewMode,
    resetFilters,
  };
}

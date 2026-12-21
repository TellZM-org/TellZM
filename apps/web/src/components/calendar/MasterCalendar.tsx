"use client";

import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { useMasterCalendar } from "../../hooks/useMasterCalendar";
import { dayInView, fetchRangeFromState, useCalendarStore } from "../../stores/calendar.store";
import { useSubCalendars } from "../../hooks/useSubCalendars";
import { useSubCalendarEvents } from "../../hooks/useCalendarEvents";
import { useCalendarFilters } from "../../hooks/useCalendarFilters";
import { MonthView } from "./MonthView";
import { WeekView } from "./WeekView";
import { YearTimelineView } from "./YearTimelineView";
import { SubCalendarSidebar } from "./SubCalendarSidebar";
import { EventDialog } from "./EventDialog";
import { SourceFilterPanel } from "./SourceFilterPanel";
import { CalendarFilterBar } from "./CalendarFilterBar";
import type { CalendarEntry, CalendarEvent } from "@axon/shared-types";

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

export function MasterCalendar({ workspaceId }: { workspaceId: string }) {
  const search = useSearchParams();
  const projectIdParam = search?.get("projectId") ?? undefined;

  const viewMode = useCalendarStore((s) => s.viewMode);
  const cursorDate = useCalendarStore((s) => s.cursorDate);
  const goPrev = useCalendarStore((s) => s.goPrev);
  const goNext = useCalendarStore((s) => s.goNext);
  const goToday = useCalendarStore((s) => s.goToday);
  const setStoreViewMode = useCalendarStore((s) => s.setViewMode);
  const setCursorDate = useCalendarStore((s) => s.setCursorDate);

  // Persistent filters (per-user, per-workspace) backed by UserPreference.
  const { filters, toggleSubCalendarHidden, setHiddenSubCalendars, setAxis, setViewMode: persistViewMode } = useCalendarFilters(workspaceId);

  // Hydrate the store viewMode from persisted prefs once they arrive.
  // Then push any subsequent in-app viewMode changes back to the preference
  // (one-way sync after initial hydration to avoid a feedback loop).
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => {
    if (!hydrated && filters.viewMode) {
      if (filters.viewMode !== viewMode) setStoreViewMode(filters.viewMode);
      setHydrated(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters.viewMode, hydrated]);
  useEffect(() => {
    if (!hydrated) return;
    if (filters.viewMode !== viewMode) persistViewMode(viewMode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewMode, hydrated]);

  // Event dialog state
  const [eventDialogOpen, setEventDialogOpen] = useState(false);
  const [eventDialogDefaults, setEventDialogDefaults] = useState<{
    subCalendarId?: string | null;
    startDate?: string | null;
    existing?: CalendarEvent | null;
    occurrenceDate?: string | null;
  }>({});

  const { data: subCalendars } = useSubCalendars(workspaceId);
  const visibleSubIds = useMemo(
    () => (subCalendars ?? []).filter((s) => !filters.hiddenSubCalendarIds.includes(s.id)).map((s) => s.id),
    [subCalendars, filters.hiddenSubCalendarIds],
  );

  const { from, to } = useMemo(() => fetchRangeFromState(viewMode, cursorDate), [viewMode, cursorDate]);

  const { data: rawData, isLoading, error } = useMasterCalendar({
    workspaceId,
    from,
    to,
    projectId: projectIdParam,
    sources: filters.sources,
    // Send the visible-sub-calendar narrowing whenever:
    //   (a) the user has hidden at least one calendar, OR
    //   (b) "Focus" mode is active (subCalendarsStrict=true)
    // Default state (nothing hidden, not strict) sends `undefined` so the
    // server returns everything, including projects/processes/GTD items
    // not linked to any calendar.
    subCalendars:
      filters.hiddenSubCalendarIds.length > 0 || filters.subCalendarsStrict
        ? visibleSubIds
        : undefined,
    subCalendarsStrict: filters.subCalendarsStrict ?? false,
    userIds: filters.userIds,
    teamIds: filters.teamIds,
    projectIds: filters.projectIds,
    bucketIds: filters.bucketIds,
  });
  // Filter client-side too so toggle-off is instant (server already filtered;
  // this just protects against stale cache during fetch).
  const data = useMemo(() => {
    if (!rawData) return rawData;
    const filteredEntries = rawData.entries.filter((e) => filters.sources.includes(e.kind));
    return { ...rawData, entries: filteredEntries };
  }, [rawData, filters.sources]);

  // We need the original CalendarEvent (not the expanded entry) to open in
  // edit mode. Lazy-fetch the events for the relevant sub-calendar when the
  // user clicks an entry, then find the matching event by id.
  const [editingSubId, setEditingSubId] = useState<string | null>(null);
  const [pendingEventId, setPendingEventId] = useState<string | null>(null);
  const { data: subEvents } = useSubCalendarEvents(editingSubId);

  // Reset cursor to today on first mount if no explicit query state.
  useEffect(() => {
    if (!cursorDate) goToday();
  }, [cursorDate, goToday]);

  const [cy, cm] = cursorDate.split("-").map((s) => parseInt(s, 10));
  const headerLabel =
    viewMode === "year"
      ? `${cy}`
      : `${MONTH_NAMES[(cm! - 1) % 12]} ${cy}`;

  const openCreateOnDate = (iso: string) => {
    if (!subCalendars || subCalendars.length === 0) {
      // No sub-calendars yet — surface a hint via the dialog (it shows an empty
      // dropdown the user must resolve, but better UX is to redirect them to
      // the sidebar's create-button. For v1 we just open the dialog with no
      // sub-calendar selected, and the validation gate kicks in.)
    }
    setEventDialogDefaults({ startDate: iso, subCalendarId: subCalendars?.[0]?.id, existing: null });
    setEventDialogOpen(true);
  };

  const openEditEvent = (entry: CalendarEntry) => {
    if (entry.kind !== "calendar_event" || !entry.subCalendarId) return;
    setEditingSubId(entry.subCalendarId);
    setPendingEventId(entry.sourceId);
    setEventDialogDefaults({
      existing: null, // populated by effect below once subEvents arrives
      occurrenceDate: entry.recurrence?.occurrenceDate ?? entry.startDate,
    });
    setEventDialogOpen(true);
  };

  // When the sub-calendar's events arrive, find the one matching the clicked entry's sourceId.
  useEffect(() => {
    if (!subEvents || !pendingEventId) return;
    if (eventDialogDefaults.existing) return;
    const match = subEvents.find((e) => e.id === pendingEventId);
    if (match) {
      setEventDialogDefaults((prev) => ({ ...prev, existing: match }));
    }
  }, [subEvents, pendingEventId, eventDialogDefaults.existing]);

  const closeEventDialog = () => {
    setEventDialogOpen(false);
    setEditingSubId(null);
    setPendingEventId(null);
    setEventDialogDefaults({});
  };

  return (
    <div className="flex h-full bg-[var(--color-bg)] text-[var(--color-text)]">
      <SubCalendarSidebar
        workspaceId={workspaceId}
        hiddenIds={filters.hiddenSubCalendarIds}
        strict={filters.subCalendarsStrict ?? false}
        onToggleVisibility={toggleSubCalendarHidden}
        onIsolate={(id) => {
          // Focus toggle: if this calendar is already the sole focus, exit
          // (clear hidden list, drop strict). Otherwise enter focus mode —
          // hide all others AND apply strict membership (so unlinked items
          // also drop out).
          const allIds = (subCalendars ?? []).map((s) => s.id);
          const isFocusedOnThis =
            (filters.subCalendarsStrict ?? false) &&
            filters.hiddenSubCalendarIds.length === allIds.length - 1 &&
            !filters.hiddenSubCalendarIds.includes(id);
          if (isFocusedOnThis) {
            setHiddenSubCalendars([], false);
          } else {
            setHiddenSubCalendars(allIds.filter((x) => x !== id), true);
          }
        }}
      />

      <div className="flex flex-col flex-1 min-w-0">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-2 sm:gap-3 px-4 py-3 border-b border-[var(--color-border)]">
          <div className="flex items-center gap-1">
            <button type="button" onClick={goPrev} className="px-2 py-1 rounded text-sm hover:bg-[var(--color-surface)]" aria-label="Previous">‹</button>
            <button type="button" onClick={goToday} className="px-3 py-1 rounded text-sm border border-[var(--color-border)] hover:bg-[var(--color-surface)]">Today</button>
            <button type="button" onClick={goNext} className="px-2 py-1 rounded text-sm hover:bg-[var(--color-surface)]" aria-label="Next">›</button>
          </div>
          <div className="text-lg font-semibold">{headerLabel}</div>

          <div className="ml-auto flex flex-wrap items-center gap-2 shrink-0">
            {/* View-mode switcher */}
            <div className="flex items-center gap-0.5 border border-[var(--color-border)] rounded p-0.5 bg-[var(--color-surface)]">
              {(["month", "week", "year"] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setStoreViewMode(m)}
                  className={`px-2.5 py-1 text-xs rounded transition-colors ${
                    viewMode === m
                      ? "bg-[var(--color-surface-2)] text-[var(--color-text)]"
                      : "text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
                  }`}
                >
                  {m === "month" ? "Month" : m === "week" ? "Week" : "Year"}
                </button>
              ))}
            </div>
            {projectIdParam && (
              <div className="flex items-center gap-2 px-2.5 py-1 rounded-full bg-[var(--color-surface)] text-xs">
                <span className="opacity-70">Project filter active</span>
              </div>
            )}
            <CalendarFilterBar
              workspaceId={workspaceId}
              values={{
                userIds: filters.userIds,
                teamIds: filters.teamIds,
                projectIds: filters.projectIds,
                bucketIds: filters.bucketIds,
              }}
              onChange={(axis, ids) => setAxis(axis, ids)}
            />
            <SourceFilterPanel workspaceId={workspaceId} />
            {data?.workspaceTimezone && (
              <span className="text-xs text-[var(--color-text-muted)]">
                {data.workspaceTimezone}
              </span>
            )}
            <button
              type="button"
              onClick={() => openCreateOnDate(dayInView(viewMode, cursorDate))}
              disabled={(subCalendars?.length ?? 0) === 0}
              className="px-3 py-1 rounded text-sm bg-[var(--color-accent)] text-white hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
              title={(subCalendars?.length ?? 0) === 0 ? "Create a sub-calendar first" : "New event"}
            >
              + Event
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-auto">
          {isLoading && (
            <div className="flex items-center justify-center h-32 text-[var(--color-text-muted)] text-sm">
              Loading calendar…
            </div>
          )}
          {error && (
            <div className="flex items-center justify-center h-32 text-[var(--color-danger)] text-sm">
              Failed to load: {(error as Error).message}
            </div>
          )}
          {data && viewMode === "month" && (
            <MonthView
              cursorDate={cursorDate}
              entries={data.entries}
              onSelectDate={(day) => {
                setCursorDate(day);
                openCreateOnDate(day);
              }}
              onSelectEntry={openEditEvent}
            />
          )}
          {data && viewMode === "week" && (
            <WeekView
              cursorDate={cursorDate}
              entries={data.entries}
              onSelectDate={openCreateOnDate}
              onSelectEntry={openEditEvent}
            />
          )}
          {data && viewMode === "year" && (
            <YearTimelineView
              cursorDate={cursorDate}
              entries={data.entries}
              routineProjectionCapHit={data.meta.routineProjectionCapHit}
              onSelectEntry={openEditEvent}
            />
          )}
        </div>

        {/* Source-count footer */}
        {data && (
          <div className="flex items-center gap-3 px-4 py-2 border-t border-[var(--color-border)] text-xs text-[var(--color-text-muted)]">
            <span>{data.entries.length} entries</span>
            {Object.entries(data.meta.counts).map(([k, n]) =>
              n > 0 ? <span key={k}>· {k}: {n}</span> : null,
            )}
            {data.meta.routineProjectionCapHit && (
              <span className="ml-auto opacity-70">
                + months beyond +12-month routine projection cap not shown
              </span>
            )}
          </div>
        )}
      </div>

      <EventDialog
        workspaceId={workspaceId}
        open={eventDialogOpen}
        subCalendars={subCalendars ?? []}
        defaultSubCalendarId={eventDialogDefaults.subCalendarId ?? null}
        defaultStartDate={eventDialogDefaults.startDate ?? null}
        existing={eventDialogDefaults.existing ?? null}
        existingOccurrenceDate={eventDialogDefaults.occurrenceDate ?? null}
        onClose={closeEventDialog}
      />
    </div>
  );
}

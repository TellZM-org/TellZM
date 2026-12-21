"use client";

import { monthGridDays } from "../../lib/calendar-month-grid";
import { todayDateISO } from "../../stores/calendar.store";
import { useMemo } from "react";
import type { CalendarEntry } from "@axon/shared-types";
import { EventBlock } from "./EventBlock";
import { RangeBar } from "./RangeBar";

/**
 * Month grid: 7 columns (Sun-Sat by default), 5–6 rows depending on month.
 * Each cell shows up to MAX_ENTRIES_PER_CELL items, plus a "+N more" badge.
 *
 * Multi-day events (`endDate` set) are rendered as RangeBars on each day they
 * intersect — segmented as start / middle / end based on the day's position
 * relative to the event's range.
 */

const MAX_ENTRIES_PER_CELL = 4;
const WEEKDAY_HEADERS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function MonthView({
  cursorDate,
  entries,
  onSelectDate,
  onSelectEntry,
}: {
  /** First day of the month being viewed, ISO YYYY-MM-DD. */
  cursorDate: string;
  entries: CalendarEntry[];
  onSelectDate?: (date: string) => void;
  /** Called when the user clicks a calendar_event chip/bar — opens the editor. */
  onSelectEntry?: (entry: CalendarEntry) => void;
}) {
  const grid = useMemo(() => buildMonthGrid(cursorDate), [cursorDate]);
  const todayISO = todayDateISO();

  // Group entries by day they touch
  const entriesByDate = useMemo(() => groupEntriesByDate(entries, grid.cells), [entries, grid.cells]);

  return (
    <div className="flex flex-col h-full bg-[var(--color-bg)]">
      {/* Weekday header */}
      <div className="grid grid-cols-7 border-b border-[var(--color-border)] text-xs font-medium text-[var(--color-text-muted)]">
        {WEEKDAY_HEADERS.map((d) => (
          <div key={d} className="px-2 py-1.5">
            {d}
          </div>
        ))}
      </div>

      {/* Day grid */}
      <div className="grid grid-cols-7 grid-rows-6 flex-1 min-h-0">
        {grid.cells.map((cell) => {
          const dateEntries = entriesByDate.get(cell.iso) ?? [];
          const isToday = cell.iso === todayISO;
          const isInMonth = cell.month === grid.targetMonth;
          return (
            <div
              key={cell.iso}
              className={`flex flex-col min-h-[80px] p-1 border-r border-b border-[var(--color-border)] last-of-type:border-r-0 ${
                isInMonth ? "" : "opacity-50"
              }`}
              onClick={() => onSelectDate?.(cell.iso)}
            >
              <div
                className={`flex items-center justify-between px-1 mb-0.5 ${
                  isToday ? "font-bold" : ""
                }`}
              >
                <span
                  className={`text-xs ${
                    isToday
                      ? "inline-flex items-center justify-center w-5 h-5 rounded-full bg-[var(--color-accent)] text-white"
                      : "text-[var(--color-text-muted)]"
                  }`}
                >
                  {cell.day}
                </span>
              </div>
              <div className="flex flex-col gap-0.5 overflow-hidden">
                {dateEntries.slice(0, MAX_ENTRIES_PER_CELL).map(({ entry, position }) => {
                  const key = `${entry.id}__${cell.iso}`;
                  const onCalEventClick = entry.kind === "calendar_event" ? onSelectEntry : undefined;
                  if (entry.endDate && entry.endDate !== entry.startDate) {
                    return <RangeBar key={key} entry={entry} position={position} onCalendarEventClick={onCalEventClick} />;
                  }
                  return <EventBlock key={key} entry={entry} onCalendarEventClick={onCalEventClick} />;
                })}
                {dateEntries.length > MAX_ENTRIES_PER_CELL && (
                  <div className="px-1 text-xs text-[var(--color-text-muted)]">
                    +{dateEntries.length - MAX_ENTRIES_PER_CELL} more
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

type Cell = { iso: string; day: number; month: number };

function buildMonthGrid(cursorDate: string): { cells: Cell[]; targetMonth: number } {
  const cells = monthGridDays(cursorDate).map((d) => ({ iso: isoDate(d), day: d.getUTCDate(), month: d.getUTCMonth() + 1 }));
  return { cells, targetMonth: parseInt(cursorDate.slice(5, 7), 10) };
}

function groupEntriesByDate(
  entries: CalendarEntry[],
  cells: Cell[],
): Map<string, Array<{ entry: CalendarEntry; position: "single" | "start" | "middle" | "end" }>> {
  const out = new Map<string, Array<{ entry: CalendarEntry; position: "single" | "start" | "middle" | "end" }>>();
  const cellSet = new Set(cells.map((c) => c.iso));

  for (const entry of entries) {
    const start = entry.startDate;
    const end = entry.endDate ?? entry.startDate;
    if (start === end) {
      pushTo(out, start, entry, "single");
      continue;
    }
    // Iterate every day in [start, end]; mark first/last/middle.
    const startMs = Date.parse(start + "T00:00:00.000Z");
    const endMs = Date.parse(end + "T00:00:00.000Z");
    for (let t = startMs; t <= endMs; t += 86_400_000) {
      const iso = new Date(t).toISOString().slice(0, 10);
      if (!cellSet.has(iso)) continue;
      const position: "start" | "middle" | "end" = t === startMs ? "start" : t === endMs ? "end" : "middle";
      pushTo(out, iso, entry, position);
    }
  }
  return out;
}

function pushTo(
  map: Map<string, Array<{ entry: CalendarEntry; position: "single" | "start" | "middle" | "end" }>>,
  iso: string,
  entry: CalendarEntry,
  position: "single" | "start" | "middle" | "end",
) {
  let arr = map.get(iso);
  if (!arr) {
    arr = [];
    map.set(iso, arr);
  }
  arr.push({ entry, position });
}

function isoDate(d: Date): string {
  return `${d.getUTCFullYear().toString().padStart(4, "0")}-${(d.getUTCMonth() + 1).toString().padStart(2, "0")}-${d.getUTCDate().toString().padStart(2, "0")}`;
}

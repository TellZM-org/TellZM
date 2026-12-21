"use client";

import { todayDateISO } from "../../stores/calendar.store";
import { useMemo } from "react";
import type { CalendarEntry } from "@axon/shared-types";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Year timeline: months across the top, entries as rows underneath. Each
 * multi-day event renders as a continuous horizontal bar across the months
 * it touches. Single-day events render as small markers on their day.
 *
 * Layout: each month is a 12-equal-share column; each day inside a month
 * occupies a fraction equal to its share of the month's day count.
 */
export function YearTimelineView({
  cursorDate,
  entries,
  routineProjectionCapHit,
  onSelectEntry,
}: {
  cursorDate: string; // 'YYYY-01-01'
  entries: CalendarEntry[];
  routineProjectionCapHit: boolean;
  onSelectEntry?: (entry: CalendarEntry) => void;
}) {
  const year = parseInt(cursorDate.split("-")[0]!, 10);
  const todayISO = todayDateISO();

  // Group entries into rows. Simple greedy packing: sort by startDate, place
  // each entry on the lowest-numbered row where it doesn't overlap the
  // previous occupant.
  const rows = useMemo(() => {
    const sorted = entries
      .filter((e) => {
        const start = new Date(`${e.startDate}T00:00:00.000Z`);
        const end = new Date(`${e.endDate ?? e.startDate}T00:00:00.000Z`);
        return end.getUTCFullYear() >= year && start.getUTCFullYear() <= year;
      })
      .sort((a, b) => (a.startDate < b.startDate ? -1 : 1));
    const out: { entry: CalendarEntry; row: number }[][] = [];
    const rowEnds: number[] = []; // last day-of-year used per row
    for (const e of sorted) {
      const startDOY = clampToYearDOY(e.startDate, year, "start");
      const endDOY = clampToYearDOY(e.endDate ?? e.startDate, year, "end");
      let row = 0;
      while (row < rowEnds.length && (rowEnds[row] ?? -1) >= startDOY) row++;
      if (out[row] === undefined) out[row] = [];
      out[row]!.push({ entry: e, row });
      rowEnds[row] = endDOY;
    }
    return out;
  }, [entries, year]);

  // Total days in the year, accounting for leap year
  const totalDays = isLeap(year) ? 366 : 365;

  return (
    <div className="flex flex-col h-full bg-[var(--color-bg)]">
      {/* Month header */}
      <div className="grid grid-cols-12 border-b border-[var(--color-border)] sticky top-0 z-10 bg-[var(--color-bg)]">
        {MONTHS.map((m, i) => (
          <div
            key={m}
            className="px-2 py-2 text-xs font-medium text-[var(--color-text-muted)] border-r border-[var(--color-border)] last:border-r-0"
          >
            {m}
          </div>
        ))}
      </div>

      {/* Timeline body */}
      <div className="flex-1 overflow-auto p-2">
        {rows.length === 0 && (
          <div className="text-sm text-[var(--color-text-muted)] py-8 text-center">
            No events in {year}.
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          {rows.map((row, rowIdx) => (
            <div key={rowIdx} className="relative h-7">
              {row.map(({ entry }) => {
                const startDOY = clampToYearDOY(entry.startDate, year, "start");
                const endDOY = clampToYearDOY(entry.endDate ?? entry.startDate, year, "end");
                const left = (startDOY / totalDays) * 100;
                const width = Math.max(0.5, ((endDOY - startDOY + 1) / totalDays) * 100);
                const continuesLeft = Date.parse(`${entry.startDate}T00:00:00.000Z`) < Date.parse(`${year}-01-01T00:00:00.000Z`);
                const continuesRight = Date.parse(`${entry.endDate ?? entry.startDate}T00:00:00.000Z`) > Date.parse(`${year}-12-31T00:00:00.000Z`);
                return (
                  <button
                    key={entry.id}
                    type="button"
                    onClick={() => entry.kind === "calendar_event" && onSelectEntry?.(entry)}
                    title={`${entry.title} (${entry.startDate}${entry.endDate && entry.endDate !== entry.startDate ? ` → ${entry.endDate}` : ""})`}
                    className={`absolute h-7 truncate text-xs px-2 hover:opacity-80 ${
                      continuesLeft ? "" : "rounded-l"
                    } ${continuesRight ? "" : "rounded-r"}`}
                    style={{
                      left: `${left}%`,
                      width: `${width}%`,
                      backgroundColor: `${entry.color}55`,
                      color: "var(--color-text)",
                      borderTop: `1px solid ${entry.color}`,
                      borderBottom: `1px solid ${entry.color}`,
                      ...(continuesLeft ? {} : { borderLeft: `3px solid ${entry.color}` }),
                      ...(continuesRight ? {} : { borderRight: `1px solid ${entry.color}` }),
                    }}
                  >
                    {continuesLeft && <span className="opacity-60">…</span>}
                    <span className="font-medium">{entry.title}</span>
                    {continuesRight && <span className="opacity-60"> …</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        {routineProjectionCapHit && (
          <div className="mt-4 px-3 py-2 rounded border border-[var(--color-border)] bg-[var(--color-surface)] text-xs text-[var(--color-text-muted)]">
            Routine occurrences are projected up to 12 months from today. Routines beyond that horizon are not shown — extend this projection cap in a future iteration if you need farther planning.
          </div>
        )}

        {/* "Today" pin */}
        {todayISO.startsWith(`${year}-`) && (
          <div className="absolute top-0 bottom-0 pointer-events-none border-l-2 border-[var(--color-accent)]" style={{ left: `${(yearDayOf(todayISO) / totalDays) * 100}%` }} />
        )}
      </div>
    </div>
  );
}

function clampToYearDOY(iso: string, year: number, edge: "start" | "end"): number {
  const d = new Date(`${iso}T00:00:00.000Z`);
  if (d.getUTCFullYear() < year) return edge === "start" ? 0 : 0;
  if (d.getUTCFullYear() > year) {
    const total = isLeap(year) ? 366 : 365;
    return edge === "start" ? total - 1 : total - 1;
  }
  return yearDayOf(iso);
}

function yearDayOf(iso: string): number {
  const d = new Date(`${iso}T00:00:00.000Z`);
  const start = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return Math.round((d.getTime() - start.getTime()) / 86_400_000);
}

function isLeap(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

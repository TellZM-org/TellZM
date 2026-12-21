"use client";

import { todayDateISO } from "../../stores/calendar.store";
import { useMemo } from "react";
import type { CalendarEntry } from "@axon/shared-types";
import { EventBlock } from "./EventBlock";

const HOURS = Array.from({ length: 24 }, (_, i) => i);
const HOUR_HEIGHT_PX = 36;
const GRID_COLS = "grid-cols-[60px_repeat(7,minmax(0,1fr))]";

/** The seven days shown, from the cursor on: the store decides which day a week starts with and fetches the same range. */
function buildWeekDays(cursorDate: string): string[] {
  const [y, m, d] = cursorDate.split("-").map((s) => parseInt(s, 10));
  const start = new Date(Date.UTC(y!, m! - 1, d!));
  return Array.from({ length: 7 }, (_, i) => new Date(start.getTime() + i * 86_400_000).toISOString().slice(0, 10));
}

type AllDayPlacement = {
  entry: CalendarEntry;
  startCol: number;
  span: number;
  lane: number;
};

function layoutAllDay(entries: CalendarEntry[], days: string[]): { placements: AllDayPlacement[]; laneCount: number } {
  const allDay = entries.filter((e) => e.allDay);
  const placements: AllDayPlacement[] = [];
  const lanes: Array<Array<{ start: number; end: number }>> = [];

  for (const entry of allDay) {
    const startIso = entry.startDate;
    const endIso = entry.endDate ?? entry.startDate;
    let startCol = days.indexOf(startIso);
    let endCol = days.indexOf(endIso);
    if (startCol < 0) startCol = 0;
    if (endCol < 0) endCol = days.length - 1;
    if (startCol > endCol) [startCol, endCol] = [endCol, startCol];
    const span = endCol - startCol + 1;
    let lane = 0;
    for (;;) {
      const occupied = lanes[lane];
      if (!occupied) {
        lanes[lane] = [{ start: startCol, end: startCol + span - 1 }];
        placements.push({ entry, startCol, span, lane });
        break;
      }
      const clash = occupied.some((r) => !(endCol < r.start || startCol > r.end));
      if (!clash) {
        occupied.push({ start: startCol, end: startCol + span - 1 });
        placements.push({ entry, startCol, span, lane });
        break;
      }
      lane++;
    }
  }
  return { placements, laneCount: Math.max(1, lanes.length) };
}

export function WeekView({
  cursorDate,
  entries,
  onSelectDate,
  onSelectEntry,
}: {
  cursorDate: string;
  entries: CalendarEntry[];
  onSelectDate?: (date: string) => void;
  onSelectEntry?: (entry: CalendarEntry) => void;
}) {
  const days = useMemo(() => buildWeekDays(cursorDate), [cursorDate]);
  const todayISO = todayDateISO();

  const byDate = useMemo(() => {
    const m = new Map<string, CalendarEntry[]>();
    for (const e of entries) {
      if (e.allDay) continue;
      const start = e.startDate;
      const end = e.endDate ?? e.startDate;
      const startMs = Date.parse(`${start}T00:00:00.000Z`);
      const endMs = Date.parse(`${end}T00:00:00.000Z`);
      for (let t = startMs; t <= endMs; t += 86_400_000) {
        const iso = new Date(t).toISOString().slice(0, 10);
        if (!days.includes(iso)) continue;
        const arr = m.get(iso) ?? [];
        if (!arr.some((x) => x.id === e.id)) arr.push(e);
        m.set(iso, arr);
      }
    }
    return m;
  }, [entries, days]);

  const allDayLayout = useMemo(() => layoutAllDay(entries, days), [entries, days]);

  const weekdayName = (iso: string) => {
    const d = new Date(`${iso}T00:00:00.000Z`);
    return d.toLocaleDateString(undefined, { weekday: "short", timeZone: "UTC" });
  };
  const dayOfMonth = (iso: string) => parseInt(iso.split("-")[2]!, 10);

  const laneHeight = 22;
  const allDayHeight = Math.max(40, allDayLayout.laneCount * laneHeight + 8);

  return (
    <div className="flex flex-col h-full min-w-0 bg-[var(--color-bg)]">
      <div className={`grid ${GRID_COLS} border-b border-[var(--color-border)]`}>
        <div className="border-r border-[var(--color-border)]" />
        {days.map((iso) => {
          const isToday = iso === todayISO;
          return (
            <div
              key={iso}
              className={`min-w-0 px-2 py-2 text-center border-r border-[var(--color-border)] last:border-r-0 ${isToday ? "bg-[var(--color-accent)]/5" : ""}`}
            >
              <div className="text-[10px] uppercase tracking-wide text-[var(--color-text-muted)]">{weekdayName(iso)}</div>
              <div className={`text-lg font-semibold ${isToday ? "text-[var(--color-accent)]" : "text-[var(--color-text)]"}`}>
                {dayOfMonth(iso)}
              </div>
            </div>
          );
        })}
      </div>

      <div className={`grid ${GRID_COLS} border-b border-[var(--color-border)]`} style={{ minHeight: allDayHeight }}>
        <div className="text-[10px] text-[var(--color-text-muted)] px-2 py-1 border-r border-[var(--color-border)]">
          all-day
        </div>
        <div className="col-span-7 grid grid-cols-7 relative min-w-0">
          {days.map((iso) => (
            <div
              key={iso}
              className="min-w-0 border-r border-[var(--color-border)] last:border-r-0"
              onClick={() => onSelectDate?.(iso)}
            />
          ))}
          {allDayLayout.placements.map((p) => (
            <div
              key={`${p.entry.id}__allday`}
              className="absolute px-0.5 min-w-0 overflow-hidden"
              style={{
                left: `${(p.startCol / 7) * 100}%`,
                width: `${(p.span / 7) * 100}%`,
                top: 4 + p.lane * laneHeight,
                height: laneHeight - 2,
              }}
            >
              <EventBlock
                entry={p.entry}
                onCalendarEventClick={p.entry.kind === "calendar_event" ? onSelectEntry : undefined}
              />
            </div>
          ))}
        </div>
      </div>

      <div className="flex-1 overflow-auto min-w-0">
        <div className={`grid ${GRID_COLS} relative`} style={{ gridAutoRows: `${HOUR_HEIGHT_PX}px` }}>
          {HOURS.flatMap((h) => [
            <div
              key={`label-${h}`}
              className="text-[10px] text-[var(--color-text-muted)] pr-2 text-right border-r border-[var(--color-border)]"
            >
              {String(h).padStart(2, "0")}:00
            </div>,
            ...days.map((iso) => (
              <div
                key={`cell-${iso}-${h}`}
                className="min-w-0 border-r border-b border-[var(--color-border)] last:border-r-0 relative"
                onClick={() => onSelectDate?.(iso)}
              >
                {(byDate.get(iso) ?? [])
                  .filter((e) => !e.allDay && e.startTime)
                  .filter((e) => parseInt(e.startTime!.split(":")[0]!, 10) === h)
                  .slice(0, 4)
                  .map((e) => {
                    const [, sm] = e.startTime!.split(":").map((s) => parseInt(s, 10));
                    const [eh, em] = (e.endTime ?? `${String(h + 1).padStart(2, "0")}:00`)
                      .split(":")
                      .map((s) => parseInt(s, 10));
                    const minutesFromHourStart = sm ?? 0;
                    const durationMin = Math.max(15, (eh! * 60 + em!) - (h * 60 + (sm ?? 0)));
                    return (
                      <button
                        key={`${e.id}__${iso}-${h}`}
                        type="button"
                        onClick={(ev) => {
                          ev.stopPropagation();
                          if (e.kind === "calendar_event") onSelectEntry?.(e);
                        }}
                        title={`${e.title} ${e.startTime}-${e.endTime ?? ""}`}
                        className="absolute left-0.5 right-0.5 truncate text-[10px] leading-tight rounded px-1 py-0.5 hover:opacity-80 min-w-0"
                        style={{
                          top: `${(minutesFromHourStart / 60) * HOUR_HEIGHT_PX}px`,
                          height: `${(durationMin / 60) * HOUR_HEIGHT_PX}px`,
                          backgroundColor: `${e.color}30`,
                          borderLeft: `3px solid ${e.color}`,
                          color: "var(--color-text)",
                        }}
                      >
                        {e.title}
                      </button>
                    );
                  })}
              </div>
            )),
          ])}
        </div>
      </div>
    </div>
  );
}
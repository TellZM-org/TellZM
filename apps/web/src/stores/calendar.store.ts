import { create } from "zustand";
import { monthGridDays } from "../lib/calendar-month-grid";

export type CalendarViewMode = "month" | "week" | "year";

type CalendarStore = {
  viewMode: CalendarViewMode;
  /** First day of the visible window (month: any day in month; week: any day in week; year: Jan 1). */
  cursorDate: string; // YYYY-MM-DD
  selectedEntryId: string | null;

  setViewMode: (m: CalendarViewMode) => void;
  setCursorDate: (d: string) => void;
  selectEntry: (id: string | null) => void;
  goToday: () => void;
  goPrev: () => void;
  goNext: () => void;
};

export function dateToISO(d: Date): string {
  return `${d.getUTCFullYear().toString().padStart(4, "0")}-${(d.getUTCMonth() + 1).toString().padStart(2, "0")}-${d.getUTCDate().toString().padStart(2, "0")}`;
}

/** Today where the person is, not in UTC. */
export function todayDateISO(): string {
  const d = new Date();
  return dateToISO(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())));
}

/** First day of the month containing `iso` (UTC). */
function monthStartISO(iso: string): string {
  const [y, m] = iso.split("-").map((s) => parseInt(s, 10));
  return `${y!.toString().padStart(4, "0")}-${m!.toString().padStart(2, "0")}-01`;
}

function shiftMonthFromMonthStart(iso: string, delta: number): string {
  const [y, m] = iso.split("-").map((s) => parseInt(s, 10));
  const dt = new Date(Date.UTC(y!, (m! - 1) + delta, 1));
  return dateToISO(dt);
}

export const useCalendarStore = create<CalendarStore>((set, get) => ({
  viewMode: "month",
  cursorDate: monthStartISO(todayDateISO()),
  selectedEntryId: null,

  setViewMode: (m) => {
    const { viewMode, cursorDate } = get();
    set({ viewMode: m, cursorDate: m === "week" ? dayInView(viewMode, cursorDate) : cursorDate });
  },
  setCursorDate: (d) => set({ cursorDate: d }),
  selectEntry: (id) => set({ selectedEntryId: id }),
  goToday: () => {
    const { viewMode } = get();
    const today = todayDateISO();
    if (viewMode === "month") {
      set({ cursorDate: monthStartISO(today) });
    } else {
      set({ cursorDate: today });
    }
  },
  goPrev: () => {
    const { viewMode, cursorDate } = get();
    if (viewMode === "year") {
      const [y] = cursorDate.split("-");
      set({ cursorDate: `${parseInt(y!, 10) - 1}-01-01` });
    } else if (viewMode === "week") {
      const [y, m, d] = cursorDate.split("-").map((s) => parseInt(s, 10));
      const dt = new Date(Date.UTC(y!, m! - 1, d! - 7));
      set({ cursorDate: dateToISO(dt) });
    } else {
      set({ cursorDate: shiftMonthFromMonthStart(monthStartISO(cursorDate), -1) });
    }
  },
  goNext: () => {
    const { viewMode, cursorDate } = get();
    if (viewMode === "year") {
      const [y] = cursorDate.split("-");
      set({ cursorDate: `${parseInt(y!, 10) + 1}-01-01` });
    } else if (viewMode === "week") {
      const [y, m, d] = cursorDate.split("-").map((s) => parseInt(s, 10));
      const dt = new Date(Date.UTC(y!, m! - 1, d! + 7));
      set({ cursorDate: dateToISO(dt) });
    } else {
      set({ cursorDate: shiftMonthFromMonthStart(monthStartISO(cursorDate), 1) });
    }
  },
}));

/** The days whose entries are asked for: the month view also shows the last and first days of the months beside it. */
export function fetchRangeFromState(viewMode: CalendarViewMode, cursorDate: string): { from: string; to: string } {
  if (viewMode !== "month") return visibleRangeFromState(viewMode, cursorDate);
  const days = monthGridDays(cursorDate);
  return { from: dateToISO(days[0]!), to: dateToISO(days[days.length - 1]!) };
}

/** Compute [from, to] visible range from current store state. */
export function visibleRangeFromState(viewMode: CalendarViewMode, cursorDate: string): { from: string; to: string } {
  const [y, m, d] = cursorDate.split("-").map((s) => parseInt(s, 10));
  if (viewMode === "year") {
    return { from: `${y}-01-01`, to: `${y}-12-31` };
  }
  if (viewMode === "week") {
    // 7-day window starting at cursor
    const start = new Date(Date.UTC(y!, m! - 1, d!));
    const end = new Date(start.getTime() + 6 * 86_400_000);
    return {
      from: cursorDate,
      to: dateToISO(end),
    };
  }
  // month view: full month (day of cursor ignored)
  const monthStart = monthStartISO(cursorDate);
  const [my, mm] = monthStart.split("-").map((s) => parseInt(s, 10));
  const end = new Date(Date.UTC(my!, mm!, 0)); // last day of month
  return {
    from: monthStart,
    to: dateToISO(end),
  };
}

/**
 * The day the person is looking at. A view that was only opened or paged stands on its first
 * day, which nobody chose: then it is today, when today is in view.
 */
export function dayInView(viewMode: CalendarViewMode, cursorDate: string): string {
  const { from, to } = visibleRangeFromState(viewMode, cursorDate);
  const today = todayDateISO();
  return cursorDate === from && from <= today && today <= to ? today : cursorDate;
}

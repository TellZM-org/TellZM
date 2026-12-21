// Recurrence engine for the master calendar (feature 055-master-calendar).
//
// Expands `CalendarEvent` rows into individual `CalendarEntry` occurrences
// over a date range, applying:
//   - Gregorian-yearly recurrence (same Greg date each year)
//   - Hijri-yearly recurrence (same Hijri date each year, using the shared
//     Umm al-Qura converter from `@axon/shared-types`)
//   - `seriesEndDate` clipping (set when a "this and future" edit splits a series)
//   - `CalendarEventOverride` rows: suppression and per-occurrence field patches
//
// Pure function — no Prisma, no I/O. The caller fetches base events + overrides
// and calls this. Designed to run on every `GET /calendar/range` request, in
// memory, in O(events × visible_years) time.

import {
  addHijriYears,
  type CalendarEntry,
  type CalendarEvent,
  type CalendarEventOverride,
  type SubCalendar,
  isHijriRangeSupported,
} from "@axon/shared-types";

const MS_PER_DAY = 86_400_000;

/** Inputs to one expansion pass. */
export type ExpandInput = {
  events: CalendarEvent[];
  overrides: CalendarEventOverride[];
  subCalendarsById: Record<string, Pick<SubCalendar, "id" | "name" | "color">>;
  /** Inclusive start of the visible range, ISO 'YYYY-MM-DD'. */
  from: string;
  /** Inclusive end of the visible range, ISO 'YYYY-MM-DD'. */
  to: string;
};

/**
 * Expand recurring events into `CalendarEntry` occurrences within
 * `[from, to]` (inclusive). Applies overrides and series-end clipping.
 * Returns entries sorted by `startDate` then `title`.
 */
export function expandRecurringEvents(input: ExpandInput): CalendarEntry[] {
  const fromDate = parseDate(input.from);
  const toDate = parseDate(input.to);
  if (toDate.getTime() < fromDate.getTime()) return [];

  // Group overrides by event id for O(1) lookup.
  const overridesByEvent = new Map<string, Map<string, CalendarEventOverride>>();
  for (const ov of input.overrides) {
    const key = isoDate(parseDate(ov.occurrenceDate));
    let inner = overridesByEvent.get(ov.calendarEventId);
    if (!inner) {
      inner = new Map();
      overridesByEvent.set(ov.calendarEventId, inner);
    }
    inner.set(key, ov);
  }

  const out: CalendarEntry[] = [];

  for (const ev of input.events) {
    if (ev.deletedAt) continue;
    const sc = input.subCalendarsById[ev.subCalendarId];
    if (!sc) continue;

    const occurrences = generateOccurrences(ev, fromDate, toDate);
    for (const occ of occurrences) {
      const overrides = overridesByEvent.get(ev.id);
      const ovKey = isoDate(occ.startDate);
      const override = overrides?.get(ovKey);
      if (override?.suppressed) continue;
      out.push(buildEntry(ev, sc, occ, override));
    }
  }

  out.sort((a, b) => {
    if (a.startDate !== b.startDate) return a.startDate < b.startDate ? -1 : 1;
    return a.title < b.title ? -1 : a.title > b.title ? 1 : 0;
  });
  return out;
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

type Occurrence = {
  startDate: Date;
  endDate: Date | null;
  isOccurrence: boolean;
  occurrenceDate: Date;
};

function generateOccurrences(ev: CalendarEvent, from: Date, to: Date): Occurrence[] {
  const seriesEnd = ev.seriesEndDate ? parseDate(ev.seriesEndDate) : null;
  const baseStart = parseDate(ev.startDate);
  const baseEnd = ev.endDate ? parseDate(ev.endDate) : null;
  const span = baseEnd ? Math.round((baseEnd.getTime() - baseStart.getTime()) / MS_PER_DAY) : 0;

  // Non-recurring events: a single occurrence at the base date (still subject to
  // overlap with [from, to]).
  if (ev.recurrenceType === "NONE") {
    if (overlaps(baseStart, baseEnd ?? baseStart, from, to)) {
      if (seriesEnd && baseStart.getTime() > seriesEnd.getTime()) return [];
      return [
        {
          startDate: baseStart,
          endDate: baseEnd,
          isOccurrence: false,
          occurrenceDate: baseStart,
        },
      ];
    }
    return [];
  }

  // Recurring events. Walk year-by-year over the visible window plus a one-year
  // pad on either side (so we catch occurrences whose start is just before
  // `from` but whose range bleeds into the visible window).
  const out: Occurrence[] = [];
  const fromYear = from.getUTCFullYear() - 1;
  const toYear = to.getUTCFullYear() + 1;
  const baseYear = baseStart.getUTCFullYear();

  for (let y = fromYear; y <= toYear; y++) {
    const yearOffset = y - baseYear;
    if (yearOffset < 0) continue;

    let occStart: Date;
    try {
      if (ev.recurrenceType === "GREGORIAN_YEARLY") {
        occStart = new Date(
          Date.UTC(baseYear + yearOffset, baseStart.getUTCMonth(), baseStart.getUTCDate()),
        );
      } else if (ev.recurrenceType === "HIJRI_YEARLY") {
        if (!isHijriRangeSupported(baseStart)) continue;
        occStart = addHijriYears(baseStart, yearOffset);
      } else {
        continue;
      }
    } catch {
      continue;
    }

    if (seriesEnd && occStart.getTime() > seriesEnd.getTime()) continue;
    const occEnd = baseEnd ? new Date(occStart.getTime() + span * MS_PER_DAY) : null;
    if (!overlaps(occStart, occEnd ?? occStart, from, to)) continue;

    out.push({
      startDate: occStart,
      endDate: occEnd,
      isOccurrence: true,
      occurrenceDate: occStart,
    });
  }

  return out;
}

function buildEntry(
  ev: CalendarEvent,
  sc: { id: string; name: string; color: string },
  occ: Occurrence,
  override: CalendarEventOverride | undefined,
): CalendarEntry {
  const startISO = isoDate(occ.startDate);
  const endISO = occ.endDate ? isoDate(occ.endDate) : null;

  // Apply override payload (if any). Note: suppression was filtered out by the
  // caller; here we only handle field overrides.
  const op = override?.overridePayload ?? {};

  const title = op.title ?? ev.title;
  const colorOverride = op.colorOverride ?? ev.colorOverride;
  const startTime = op.startTime ?? ev.startTime;
  const endTime = op.endTime ?? ev.endTime;
  // overridePayload.endDate may shift the end of one occurrence; compute span change
  const endDate = op.endDate ?? endISO;

  const recurrence: CalendarEntry["recurrence"] | undefined =
    ev.recurrenceType === "NONE"
      ? undefined
      : {
          type: ev.recurrenceType,
          isOccurrence: occ.isOccurrence,
          originalEventId: ev.id,
          occurrenceDate: isoDate(occ.occurrenceDate),
        };

  return {
    kind: "calendar_event",
    id: occ.isOccurrence ? `${ev.id}__${isoDate(occ.occurrenceDate)}` : ev.id,
    sourceId: ev.id,
    subCalendarId: sc.id,
    subCalendarName: sc.name,
    title,
    startDate: startISO,
    endDate,
    allDay: ev.allDay,
    startTime: ev.allDay ? null : startTime ?? null,
    endTime: ev.allDay ? null : endTime ?? null,
    color: colorOverride ?? sc.color,
    icon: "calendar_event",
    link: `#calendar-event/${ev.id}`,
    recurrence,
  };
}

// ---------------------------------------------------------------------------
// Date helpers — work in UTC to avoid local-tz drift
// ---------------------------------------------------------------------------

function parseDate(iso: string): Date {
  // Accepts 'YYYY-MM-DD' or full ISO. Strips the time component to UTC midnight.
  const datePart = iso.slice(0, 10);
  const parts = datePart.split("-").map((s) => parseInt(s, 10));
  const y = parts[0];
  const m = parts[1];
  const d = parts[2];
  if (
    y === undefined || m === undefined || d === undefined ||
    !Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)
  ) {
    throw new Error(`recurrence.parseDate: invalid date string '${iso}'`);
  }
  return new Date(Date.UTC(y, m - 1, d));
}

function isoDate(d: Date): string {
  const y = d.getUTCFullYear().toString().padStart(4, "0");
  const m = (d.getUTCMonth() + 1).toString().padStart(2, "0");
  const day = d.getUTCDate().toString().padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function overlaps(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): boolean {
  return aStart.getTime() <= bEnd.getTime() && aEnd.getTime() >= bStart.getTime();
}

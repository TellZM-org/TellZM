import { z } from "zod";

// Schedules and calendar days (spec 080, R9). No new dependency: the zone offset
// of an instant comes from Intl.DateTimeFormat, and every calendar step is pure
// UTC arithmetic on year/month/day values that are already in the zone.

const DAY_MS = 86_400_000;
const MINUTE_MS = 60_000;
const MAX_SEARCH_DAYS = 400;

// ─── Config ──────────────────────────────────────────────────────────

/** The shape of an IANA zone name: "Area/City", "America/Argentina/Buenos_Aires", "Etc/GMT+5". */
const IANA_SHAPE = /^[A-Z][A-Za-z_+-]*(?:\/[A-Za-z0-9_+-]+)+$/;

/**
 * Accepts "UTC", "GMT", and IANA zone names as spelled ("Europe/London", "Asia/Kolkata").
 * Offsets ("+05:00"), abbreviations ("est") and lower-case spellings ("utc") are refused.
 * The shape check is followed by `Intl`, which refuses a well-shaped name it does not
 * know ("Mars/Olympus"). Intl's own zone list is not used: aliases vary by ICU version.
 */
export function isValidTimeZone(zone: string): boolean {
  if (zone === "UTC" || zone === "GMT") return true;
  if (!IANA_SHAPE.test(zone)) return false;
  try {
    return Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

const TimeOfDaySchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a 24-hour time, HH:mm");

const TimeZoneSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(isValidTimeZone, "Unknown time zone");

const scheduleBase = {
  time: TimeOfDaySchema,
  timeZone: TimeZoneSchema,
};

// `days` uses JavaScript numbering: 0 = Sunday … 6 = Saturday.
export const ScheduleConfigSchema = z.discriminatedUnion("frequency", [
  z.object({ frequency: z.literal("daily"), ...scheduleBase }),
  z.object({ frequency: z.literal("weekdays"), ...scheduleBase }),
  z.object({
    frequency: z.literal("weekly"),
    days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
    ...scheduleBase,
  }),
  z.object({
    frequency: z.literal("monthly"),
    // A day the month does not have runs on its last day (see nextOccurrence).
    dayOfMonth: z.number().int().min(1).max(31),
    ...scheduleBase,
  }),
]);

export type ScheduleConfig = z.infer<typeof ScheduleConfigSchema>;

// ─── Calendar days ───────────────────────────────────────────────────

export type CalendarDay = { year: number; month: number; day: number };

export function formatIsoDay(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Parses "YYYY-MM-DD". Returns null for anything that is not a real calendar day. */
export function parseIsoDay(value: string): CalendarDay | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  return { year, month, day };
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Whole days from `b` to `a` (a - b). */
export function daysBetween(a: CalendarDay, b: CalendarDay): number {
  return Math.round(
    (Date.UTC(a.year, a.month - 1, a.day) - Date.UTC(b.year, b.month - 1, b.day)) / DAY_MS,
  );
}

export function addCalendarDays(day: CalendarDay, amount: number): CalendarDay {
  const shifted = new Date(Date.UTC(day.year, day.month - 1, day.day + amount));
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

/** Adds calendar months; a day the target month lacks becomes its last day (31 Jan + 1 month = 28/29 Feb). */
export function addCalendarMonths(day: CalendarDay, amount: number): CalendarDay {
  const total = day.year * 12 + (day.month - 1) + amount;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  return { year, month, day: Math.min(day.day, daysInMonth(year, month)) };
}

// ─── Zone offsets ────────────────────────────────────────────────────

export type WallClock = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
};

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(zone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(zone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(zone, formatter);
  }
  return formatter;
}

/** The wall clock reading of `instantMs` in `zone`. */
export function wallClockAt(instantMs: number, zone: string): WallClock {
  const parts = formatterFor(zone).formatToParts(new Date(instantMs));
  const read = (type: Intl.DateTimeFormatPartTypes): number => {
    const part = parts.find((candidate) => candidate.type === type);
    return part ? Number(part.value) : Number.NaN;
  };
  return {
    year: read("year"),
    month: read("month"),
    day: read("day"),
    hour: read("hour") % 24,
    minute: read("minute"),
    second: read("second"),
  };
}

function wallAsUtcMs(wall: WallClock): number {
  return Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
}

/** Offset of `zone` from UTC at `instantMs`, in milliseconds (east is positive). */
export function zoneOffsetMs(instantMs: number, zone: string): number {
  const wholeSeconds = Math.floor(instantMs / 1000) * 1000;
  return wallAsUtcMs(wallClockAt(wholeSeconds, zone)) - wholeSeconds;
}

export function calendarDayInZone(date: Date, zone: string): CalendarDay {
  const wall = wallClockAt(date.getTime(), zone);
  return { year: wall.year, month: wall.month, day: wall.day };
}

/** The calendar day ("YYYY-MM-DD") of `date` in `zone`. */
export function isoDayInZone(date: Date, zone: string): string {
  const day = calendarDayInZone(date, zone);
  return formatIsoDay(day.year, day.month, day.day);
}

// ─── Wall time to instant ────────────────────────────────────────────

/**
 * The instant at which `zone`'s clock first reads the wall time `wallMs`
 * (a wall time written as if it were UTC).
 *
 * - An ordinary time has one answer.
 * - A repeated time (clocks go back) has two; the first is returned, so the run
 *   happens once.
 * - A missing time (clocks go forward) has none; the run goes to the transition
 *   instant, the first valid minute after the gap.
 */
export function wallTimeToInstant(wallMs: number, zone: string): number {
  const offsetBefore = zoneOffsetMs(wallMs - DAY_MS, zone);
  const offsetAfter = zoneOffsetMs(wallMs + DAY_MS, zone);
  const candidates: number[] = [];
  for (const offset of [offsetBefore, offsetAfter]) {
    const instant = wallMs - offset;
    if (zoneOffsetMs(instant, zone) === offset && !candidates.includes(instant)) {
      candidates.push(instant);
    }
  }
  if (candidates.length > 0) {
    return Math.min(...candidates);
  }
  return transitionInstant(wallMs - DAY_MS, wallMs + DAY_MS, zone);
}

/**
 * Binary search, to the minute, for the first instant whose offset equals the
 * offset at `hiMs`. Both bounds are minute-aligned, so `hiMs - loMs` is a whole
 * number of minutes and the midpoint always lies strictly inside the range.
 */
function transitionInstant(loMs: number, hiMs: number, zone: string): number {
  const offsetAtHi = zoneOffsetMs(hiMs, zone);
  let lo = loMs;
  let hi = hiMs;
  while (hi - lo > MINUTE_MS) {
    const mid = lo + Math.floor((hi - lo) / 2 / MINUTE_MS) * MINUTE_MS;
    if (zoneOffsetMs(mid, zone) === offsetAtHi) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return hi;
}

// ─── Next occurrence ─────────────────────────────────────────────────

function dayMatches(config: ScheduleConfig, year: number, month: number, day: number, weekday: number): boolean {
  if (config.frequency === "daily") return true;
  if (config.frequency === "weekdays") return weekday >= 1 && weekday <= 5;
  if (config.frequency === "weekly") return config.days.includes(weekday);
  // A 31st in a 30-day month, or in February, runs on that month's last day.
  return day === Math.min(config.dayOfMonth, daysInMonth(year, month));
}

/**
 * The first occurrence strictly after `after`, in the config's time zone.
 *
 * Each local day contributes at most one instant: the earliest one that exists.
 * So a repeated hour runs once, and a day that was skipped because the earlier
 * instant had already passed is not run again at the later instant.
 */
export function nextOccurrence(config: ScheduleConfig, after: Date): Date {
  const afterMs = after.getTime();
  if (Number.isNaN(afterMs)) {
    throw new RangeError("nextOccurrence: 'after' is not a valid date");
  }
  const zone = config.timeZone;
  const hour = Number(config.time.slice(0, 2));
  const minute = Number(config.time.slice(3, 5));
  const today = calendarDayInZone(after, zone);
  const todayUtc = Date.UTC(today.year, today.month - 1, today.day);

  // Start one local day early, so an instant on the previous day can still qualify.
  for (let offsetDays = -1; offsetDays <= MAX_SEARCH_DAYS; offsetDays++) {
    const candidate = new Date(todayUtc + offsetDays * DAY_MS);
    const year = candidate.getUTCFullYear();
    const month = candidate.getUTCMonth() + 1;
    const day = candidate.getUTCDate();
    if (!dayMatches(config, year, month, day, candidate.getUTCDay())) continue;
    const instant = wallTimeToInstant(Date.UTC(year, month - 1, day, hour, minute), zone);
    if (instant > afterMs) {
      return new Date(instant);
    }
  }
  throw new Error("nextOccurrence: no occurrence found within the search window");
}

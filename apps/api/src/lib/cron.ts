import { workflowV2 } from "@axon/shared-types";

// When something with a cron expression runs next. Five fields: minute, hour, day of the month, month, day of the week.
// Each field takes "*", numbers, lists, ranges and steps; months and days of the week also their English short names.
// A time that the clocks skip runs right after the gap, a repeated one runs once, as for the schedules of workflows.

const { isValidTimeZone, wallClockAt, wallTimeToInstant } = workflowV2;

const DAY_MS = 86_400_000;
/** 29 February is at most eight years away. */
const MAX_SEARCH_DAYS = 8 * 366;

const MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const WEEKDAYS = ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"];

type Field = { min: number; max: number; names?: string[] };
const FIELDS: readonly Field[] = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  { min: 1, max: 12, names: MONTHS },
  // Both 0 and 7 are Sunday.
  { min: 0, max: 7, names: WEEKDAYS },
];

type Cron = { minutes: number[]; hours: number[]; days: Set<number>; months: Set<number>; weekdays: Set<number>; anyDay: boolean; anyWeekday: boolean };

function readValue(text: string, { min, max, names }: Field): number | null {
  const named = names?.indexOf(text.toUpperCase()) ?? -1;
  const value = named >= 0 ? named + min : /^\d{1,2}$/.test(text) ? Number(text) : NaN;
  return value >= min && value <= max ? value : null;
}

function readField(text: string, field: Field): Set<number> | null {
  const values = new Set<number>();
  for (const part of text.split(",")) {
    const match = /^(\*|[^-/]+)(?:-([^-/]+))?(?:\/(\d{1,2}))?$/.exec(part);
    if (!match) return null;
    const [, first = "", last, stepText] = match;
    const step = stepText === undefined ? 1 : Number(stepText);
    if (step === 0 || (first === "*" && last !== undefined)) return null;
    const from = first === "*" ? field.min : readValue(first, field);
    // "5/15" goes on to the end of the field, "5" is only 5.
    const to = last !== undefined ? readValue(last, field) : first === "*" || stepText !== undefined ? field.max : from;
    if (from === null || to === null || from > to) return null;
    for (let value = from; value <= to; value += step) values.add(value);
  }
  return values;
}

function readCron(expression: string): Cron | null {
  const texts = expression.trim().split(/\s+/);
  if (texts.length !== FIELDS.length) return null;
  const sets = FIELDS.map((field, i) => readField(texts[i]!, field));
  const [minutes, hours, days, months, weekdays] = sets;
  if (!minutes || !hours || !days || !months || !weekdays) return null;
  if (weekdays.has(7)) weekdays.add(0);
  const ascending = (values: Set<number>) => [...values].sort((a, b) => a - b);
  return {
    minutes: ascending(minutes), hours: ascending(hours), days, months, weekdays,
    anyDay: texts[2]!.startsWith("*"), anyWeekday: texts[4]!.startsWith("*"),
  };
}

/** With a day of the month and a day of the week, either of them is enough, as in every cron. */
function runsOn(cron: Cron, date: Date): boolean {
  if (!cron.months.has(date.getUTCMonth() + 1)) return false;
  const day = cron.days.has(date.getUTCDate());
  const weekday = cron.weekdays.has(date.getUTCDay());
  return cron.anyDay || cron.anyWeekday ? day && weekday : day || weekday;
}

/** Whether two runs are always at least about an hour apart. */
export function runsHourlyAtMost(expression: string): boolean {
  return readCron(expression)?.minutes.length === 1;
}

/** The first run strictly after `after`; null for an expression or a time zone that is not valid, or that never comes. */
export function nextCronRun(expression: string, timeZone: string, after: Date): Date | null {
  const cron = readCron(expression);
  if (cron === null || !isValidTimeZone(timeZone)) return null;
  const now = wallClockAt(after.getTime(), timeZone);
  const today = Date.UTC(now.year, now.month - 1, now.day);
  for (let ahead = 0; ahead <= MAX_SEARCH_DAYS; ahead++) {
    const day = today + ahead * DAY_MS;
    if (!runsOn(cron, new Date(day))) continue;
    for (const hour of cron.hours) {
      if (ahead === 0 && hour < now.hour) continue;
      for (const minute of cron.minutes) {
        if (ahead === 0 && hour === now.hour && minute < now.minute) continue;
        const instant = wallTimeToInstant(day + (hour * 60 + minute) * 60_000, timeZone);
        if (instant > after.getTime()) return new Date(instant);
      }
    }
  }
  return null;
}

import { workflowV2 } from "@axon/shared-types";
import type { ReportScheduleFrequency } from "@axon/shared-types";

// When a report is saved (spec 084, research R6). Pure functions.

const { isoDayInZone, isValidTimeZone, nextOccurrence } = workflowV2;

const MONDAY = 1;
/** More than two years of daily saving; it only bounds the loop. */
const MAX_PLANNED = 800;

/** The start of the next planned day after `after`: each day, or each Monday. */
export function nextRun(frequency: ReportScheduleFrequency, timeZone: string, after: Date): Date {
  return frequency === "weekly"
    ? nextOccurrence({ frequency: "weekly", days: [MONDAY], time: "00:00", timeZone }, after)
    : nextOccurrence({ frequency: "daily", time: "00:00", timeZone }, after);
}

/**
 * The planned time after a change of the settings. A zone further east can already be in a planned day that had not
 * begun in the old zone; that day is due now, or it would be lost. An old zone that is no longer known must not stand
 * in the way: the change is what repairs it.
 */
export function replan(oldZone: string, frequency: ReportScheduleFrequency, timeZone: string, now: Date): Date {
  const today = isoDayInZone(now, timeZone);
  const planned = isValidTimeZone(oldZone) && (frequency === "daily" || dayToDate(today).getUTCDay() === MONDAY);
  return planned && today > isoDayInZone(now, oldZone) ? now : nextRun(frequency, timeZone, now);
}

export type DueDecision = {
  /** The day to save now, or null when no planned day is still running. */
  day: string | null;
  /** Planned days that ended without a snapshot. They stay gaps. */
  missed: number;
  /** The planned time to store when nothing is saved now. */
  nextRunAt: Date;
};

/** What to do with a report whose planned time is `plannedAt`. */
export function decideDue(frequency: ReportScheduleFrequency, timeZone: string, plannedAt: Date, now: Date): DueDecision {
  const today = isoDayInZone(now, timeZone);
  let missed = 0;
  let planned = plannedAt;
  while (planned <= now && missed < MAX_PLANNED) {
    const day = isoDayInZone(planned, timeZone);
    if (day === today) return { day, missed, nextRunAt: planned };
    missed++;
    planned = nextRun(frequency, timeZone, planned);
  }
  return { day: null, missed, nextRunAt: planned > now ? planned : nextRun(frequency, timeZone, now) };
}

/** A calendar day as the snapshot table stores it: 00:00 UTC of that date. */
export function dayToDate(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

export function dateToDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

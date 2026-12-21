// Routine projection (feature 055-master-calendar).
//
// `RoutineRun` is the canonical materialisation of routine schedules (used by
// feature 038 weekly-radar). The master calendar surfaces existing runs in the
// visible window. For dates beyond the latest materialised run, we *project*
// virtual run dates from the routine's schedule rule — capped at +12 months
// from `now` (research decision 5).
//
// This file is a small in-memory projector. It does NOT write to the DB —
// virtual runs are a read-side computation only.

import type { RecurFrequency } from "@prisma/client";

const MS_PER_DAY = 86_400_000;

export type RoutineForProjection = {
  id: string;
  name: string;
  color: string | null;
  isActive: boolean;
  frequency: RecurFrequency;
  interval: number;
  daysOfWeek: number[];        // 0 = Sunday … 6 = Saturday
  dayOfMonth: number | null;
  monthOfYear: number | null;  // 1-12 (only used by YEARLY)
  startDate: Date;
  endDate: Date | null;
};

export type ProjectedRun = {
  routineId: string;
  routineName: string;
  routineColor: string | null;
  /** Virtual id for React keys. Format: `proj_${routineId}_${YYYY-MM-DD}`. */
  virtualId: string;
  date: Date;
};

const DEFAULT_HORIZON_MONTHS = 12;

/**
 * Project virtual runs for a routine that fall in `[from, to]` (inclusive)
 * AND within +`horizonMonths` of `now`. Caller filters out dates that are
 * already covered by real `RoutineRun` rows.
 */
export function projectRoutineRuns(
  routine: RoutineForProjection,
  from: Date,
  to: Date,
  now: Date = new Date(),
  horizonMonths: number = DEFAULT_HORIZON_MONTHS,
): ProjectedRun[] {
  if (!routine.isActive) return [];

  // Don't project past the routine's own endDate, the visible range, or the cap.
  const cap = addMonths(now, horizonMonths);
  // A run may carry a time, so first and last days count in full.
  const upper = endOfDay(minDate(to, cap, routine.endDate ?? to));
  const lower = maxDate(from, routine.startDate, atUTCMidnight(now));
  if (upper.getTime() < lower.getTime()) return [];

  const dates: Date[] = [];

  switch (routine.frequency) {
    case "DAILY": {
      // Every `interval` days starting at routine.startDate
      const stride = Math.max(1, routine.interval) * MS_PER_DAY;
      // Align to the routine's startDate cadence
      const offsetFromStart =
        Math.floor((lower.getTime() - routine.startDate.getTime()) / stride) * stride;
      let cursor = new Date(routine.startDate.getTime() + offsetFromStart);
      while (cursor.getTime() < lower.getTime()) cursor = new Date(cursor.getTime() + stride);
      while (cursor.getTime() <= upper.getTime()) {
        dates.push(new Date(cursor.getTime()));
        cursor = new Date(cursor.getTime() + stride);
      }
      break;
    }

    case "WEEKLY": {
      // Every `interval` weeks, on each weekday in `daysOfWeek`
      if (routine.daysOfWeek.length === 0) break;
      const week = Math.max(1, routine.interval) * 7 * MS_PER_DAY;
      const start0 = atUTCMidnight(routine.startDate);
      let cursor = atUTCMidnight(lower);
      // Step back to the most recent week boundary aligned to start0
      while (((cursor.getTime() - start0.getTime()) % week + week) % week !== 0) {
        cursor = new Date(cursor.getTime() - MS_PER_DAY);
      }
      while (cursor.getTime() <= upper.getTime()) {
        for (const dow of routine.daysOfWeek) {
          const candidate = new Date(cursor.getTime() + ((dow - cursor.getUTCDay()) + 7) % 7 * MS_PER_DAY);
          if (candidate.getTime() >= lower.getTime() && candidate.getTime() <= upper.getTime()) {
            dates.push(candidate);
          }
        }
        cursor = new Date(cursor.getTime() + week);
      }
      break;
    }

    case "MONTHLY": {
      // On `dayOfMonth` every `interval` months
      const dom = routine.dayOfMonth ?? routine.startDate.getUTCDate();
      let cursor = new Date(Date.UTC(lower.getUTCFullYear(), lower.getUTCMonth(), dom));
      if (cursor.getTime() < lower.getTime()) cursor = addMonths(cursor, 1);
      while (cursor.getTime() <= upper.getTime()) {
        dates.push(new Date(cursor.getTime()));
        cursor = addMonths(cursor, Math.max(1, routine.interval));
      }
      break;
    }

    case "YEARLY": {
      // On (monthOfYear, dayOfMonth) every `interval` years
      const month = (routine.monthOfYear ?? routine.startDate.getUTCMonth() + 1) - 1;
      const dom = routine.dayOfMonth ?? routine.startDate.getUTCDate();
      let cursor = new Date(Date.UTC(lower.getUTCFullYear(), month, dom));
      if (cursor.getTime() < lower.getTime()) cursor = new Date(Date.UTC(cursor.getUTCFullYear() + 1, month, dom));
      while (cursor.getTime() <= upper.getTime()) {
        dates.push(new Date(cursor.getTime()));
        cursor = new Date(Date.UTC(cursor.getUTCFullYear() + Math.max(1, routine.interval), month, dom));
      }
      break;
    }

    default:
      return [];
  }

  return dates.map((d) => ({
    routineId: routine.id,
    routineName: routine.name,
    routineColor: routine.color,
    virtualId: `proj_${routine.id}_${isoDate(d)}`,
    date: d,
  }));
}

/**
 * Helper: report whether the visible range `[from, to]` extends past the
 * +12-month projection cap from `now`. The route uses this to set the
 * `meta.routineProjectionCapHit` flag on the response (UI shows a hint).
 */
export function rangeExceedsProjectionCap(
  from: Date,
  to: Date,
  now: Date = new Date(),
  horizonMonths: number = DEFAULT_HORIZON_MONTHS,
): boolean {
  return to.getTime() > addMonths(now, horizonMonths).getTime();
}

// ---------------------------------------------------------------------------
// Date helpers (UTC)
// ---------------------------------------------------------------------------

function addMonths(d: Date, n: number): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, d.getUTCDate()));
}

function atUTCMidnight(d: Date): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export function endOfDay(d: Date): Date {
  return new Date(atUTCMidnight(d).getTime() + MS_PER_DAY - 1);
}

function minDate(...ds: Date[]): Date {
  return new Date(Math.min(...ds.map((d) => d.getTime())));
}

function maxDate(...ds: Date[]): Date {
  return new Date(Math.max(...ds.map((d) => d.getTime())));
}

function isoDate(d: Date): string {
  const y = d.getUTCFullYear().toString().padStart(4, "0");
  const m = (d.getUTCMonth() + 1).toString().padStart(2, "0");
  const day = d.getUTCDate().toString().padStart(2, "0");
  return `${y}-${m}-${day}`;
}

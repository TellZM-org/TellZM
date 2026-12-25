import type { ReportTileHistory } from "@axon/shared-types";

const DAY_MS = 86_400_000;
const WEEK = 7;
const MONDAY = 1;

/** A saved day has no time and no zone of its own; it is always written and read as UTC. */
export function dayMs(day: string): number {
  return Date.parse(`${day}T00:00:00Z`);
}

export function formatDay(day: string | number, style: "long" | "short" = "long"): string {
  const date = new Date(typeof day === "number" ? day : dayMs(day));
  return date.toLocaleDateString(undefined, {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    ...(style === "long" ? { weekday: "short", year: "numeric" } : {}),
  });
}

/** The day `count` days before today, as the server writes it. */
export function daysAgo(count: number, now: number = Date.now()): string {
  return new Date(now - count * DAY_MS).toISOString().slice(0, 10);
}

export type LinePoint = { at: number; value: number | null };

/**
 * The saved values as a line. An empty point stands wherever a planned day has no figure, so that the line breaks
 * there: a gap is neither a zero nor a straight line.
 */
export function lineOf(points: ReportTileHistory["points"]): LinePoint[] {
  const line: LinePoint[] = [];
  let previous: number | null = null;
  for (const point of points) {
    const at = dayMs(point.day);
    if (previous !== null && nextPlanned(previous, point.weekly === true) < at) line.push({ at: previous + DAY_MS / 2, value: null });
    line.push({ at, value: point.status === "ok" ? (point.value ?? null) : null });
    previous = at;
  }
  return line;
}

/** The first planned day after `at`: the next day, or the next Monday. */
function nextPlanned(at: number, weekly: boolean): number {
  const untilMonday = (WEEK + MONDAY - new Date(at).getUTCDay()) % WEEK || WEEK;
  return at + (weekly ? untilMonday : 1) * DAY_MS;
}

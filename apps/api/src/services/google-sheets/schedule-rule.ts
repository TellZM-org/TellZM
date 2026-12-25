/**
 * Which mapping row of Google Sheets wants a repeating sync, and at which interval.
 *
 * Pure: no database and no queue. The pass over all schedules and the bringing in line of one mapping both ask
 * this, so they cannot disagree.
 */
import { isAllowedSheetsInterval } from "../../lib/schedules.js";

export type ScheduleWish = { kind: "none" } | { kind: "every"; minutes: number } | { kind: "invalid"; minutes: string };

export function scheduleWish(row: { direction: string; status: string; config: unknown }): ScheduleWish {
  if (row.direction !== "INBOUND") return { kind: "none" };
  if (row.status === "paused" || row.status === "orphan") return { kind: "none" };
  const pull = pullIntervalOf(row.config);
  if (pull === null) return { kind: "none" };
  if (!isAllowedSheetsInterval(pull.intervalMinutes)) return { kind: "invalid", minutes: String(pull.intervalMinutes) };
  return { kind: "every", minutes: pull.intervalMinutes };
}

function pullIntervalOf(config: unknown): { intervalMinutes: unknown } | null {
  if (typeof config !== "object" || config === null) return null;
  if (!("kind" in config) || config.kind !== "pull") return null;
  return { intervalMinutes: "intervalMinutes" in config ? config.intervalMinutes : undefined };
}

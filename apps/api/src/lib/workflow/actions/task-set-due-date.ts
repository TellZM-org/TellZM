import { z } from "zod";
import { workflowV2 } from "@axon/shared-types";
import { DateTextSchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import { CANNOT_EDIT, applyTaskUpdate, failed, ownerHolds } from "./task-common.js";
import type { ActionModule, ActionRunContext, StepOutcome } from "./registry.js";

// task.set_due_date (catalogue "Task actions"): edit_tasks covering the task; runs through updateTask.
// `date` is an expression (`today + 7d`, `today - 2m`) or an absolute date. The rendered config
// already has the placeholders filled in, so an ISO date (from `{{task.dueDate}}`) reaches here too.
//
// A due date is a calendar day. `today ± N` counts days in the workspace's time zone, and the day is
// stored at 00:00 UTC, the way a date-only value is stored elsewhere (`new Date("YYYY-MM-DD")`).

const Config = z.object({ date: DateTextSchema });

/** The calendar day `amount` days or months from `day`, at 00:00 UTC. Months clamp to the month's last day. */
function shiftedDay(day: { year: number; month: number; day: number }, amount: number, unit: "d" | "m"): Date {
  if (unit === "d") return new Date(Date.UTC(day.year, day.month - 1, day.day + amount));
  const firstOfTarget = new Date(Date.UTC(day.year, day.month - 1 + amount, 1));
  const lastDay = new Date(Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth() + 1, 0)).getUTCDate();
  return new Date(Date.UTC(firstOfTarget.getUTCFullYear(), firstOfTarget.getUTCMonth(), Math.min(day.day, lastDay)));
}

/**
 * The due date a `date` value names at `now`, or null when it is neither an expression nor a date.
 * `timeZone` is the workspace's (the run context's); it decides which calendar day "today" is.
 */
export function parseDueDate(text: string, now: Date, timeZone: string): Date | null {
  const trimmed = text.trim();
  const expression = workflowV2.parseDateExpression(trimmed);
  if (expression !== null) {
    return shiftedDay(workflowV2.calendarDayInZone(now, timeZone), expression.amount, expression.unit);
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    const absolute = new Date(trimmed);
    return Number.isNaN(absolute.getTime()) ? null : absolute;
  }
  return null;
}

async function setDueDate(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);
  const due = parseDueDate(config.date, new Date(), ctx.context.timeZone);
  if (due === null) return failed(`${config.date} is not a date`);
  const dueDate = due.toISOString();
  return applyTaskUpdate(ctx, dry, async () => ({
    ok: true,
    value: { data: { dueDate }, details: { dueDate } },
  }));
}

export const taskSetDueDate: ActionModule = {
  type: "task.set_due_date",
  authority: (owner) => ownerHolds(owner, "edit_tasks", CANNOT_EDIT),
  plan: (ctx) => setDueDate(ctx, true),
  run: (ctx) => setDueDate(ctx, false),
};

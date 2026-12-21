import {
  addMinutes,
  addHours,
  addDays,
  addWeeks,
  addMonths,
  addYears,
  setDate,
  getDaysInMonth,
  getDay,
} from "date-fns";
import type { RecurFrequency } from "@axon/shared-types";
import { recurringTasksQueue } from "./queues.js";

export { recurringTasksQueue };

export function computeNextRunAt(
  frequency: RecurFrequency,
  interval: number,
  daysOfWeek: number[] | undefined,
  dayOfMonth: number | undefined | null,
  currentNextRunAt: Date,
): Date {
  switch (frequency) {
    case "MINUTELY":
      return addMinutes(currentNextRunAt, interval);

    case "HOURLY":
      return addHours(currentNextRunAt, interval);

    case "DAILY":
      return addDays(currentNextRunAt, interval);

    case "WEEKLY": {
      if (daysOfWeek && daysOfWeek.length > 0) {
        const sorted = [...daysOfWeek].sort((a, b) => a - b);
        const currentDow = getDay(currentNextRunAt);

        // Find the next matching day after the current day of week
        const nextDow = sorted.find((d) => d > currentDow);
        if (nextDow !== undefined) {
          return addDays(currentNextRunAt, nextDow - currentDow);
        }

        // Wrap around: go to the first day of next week cycle
        const daysUntilEndOfWeek = 7 - currentDow;
        const weeksToAdd = interval - 1;
        const daysToAdd = daysUntilEndOfWeek + weeksToAdd * 7 + sorted[0]!;
        return addDays(currentNextRunAt, daysToAdd);
      }
      return addWeeks(currentNextRunAt, interval);
    }

    case "BIWEEKLY":
      return addWeeks(currentNextRunAt, 2 * interval);

    case "MONTHLY": {
      const nextMonth = addMonths(currentNextRunAt, interval);
      if (dayOfMonth != null) {
        const maxDay = getDaysInMonth(nextMonth);
        const clampedDay = Math.min(dayOfMonth, maxDay);
        return setDate(nextMonth, clampedDay);
      }
      return nextMonth;
    }

    case "QUARTERLY":
      return addMonths(currentNextRunAt, 3 * interval);

    case "YEARLY":
      return addYears(currentNextRunAt, interval);
  }
}

export async function scheduleNextRun(
  ruleId: string,
  nextRunAt: Date,
): Promise<void> {
  const delay = Math.max(0, nextRunAt.getTime() - Date.now());
  await recurringTasksQueue.add(
    "generate-task",
    { recurringRuleId: ruleId },
    {
      jobId: `recurring-${ruleId}`,
      delay,
      removeOnComplete: true,
    },
  );
}

export async function cancelScheduledRun(ruleId: string): Promise<void> {
  const job = await recurringTasksQueue.getJob(`recurring-${ruleId}`);
  if (job) {
    await job.remove();
  }
}

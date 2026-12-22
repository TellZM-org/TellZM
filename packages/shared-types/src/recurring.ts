import { z } from "zod";
import { updateOf } from "./update-of.js";

export const RecurFrequencyEnum = z.enum([
  "MINUTELY",
  "HOURLY",
  "DAILY",
  "WEEKLY",
  "BIWEEKLY",
  "MONTHLY",
  "QUARTERLY",
  "YEARLY",
]);

export type RecurFrequency = z.output<typeof RecurFrequencyEnum>;

export const CreateRecurringRuleSchema = z.object({
  frequency: RecurFrequencyEnum,
  interval: z.number().int().min(1).default(1),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).optional(),
  dayOfMonth: z.number().int().min(1).max(31).optional(),
  monthOfYear: z.number().int().min(1).max(12).optional(),
  startDate: z.string().datetime(),
  endDate: z.string().datetime().optional(),
  maxOccurrences: z.number().int().min(1).optional(),
  timezone: z.string().default("UTC"),
});

export type CreateRecurringRuleInput = z.output<typeof CreateRecurringRuleSchema>;

export const UpdateRecurringRuleSchema = updateOf(CreateRecurringRuleSchema);

export type UpdateRecurringRuleInput = z.output<typeof UpdateRecurringRuleSchema>;

export type RecurringRuleDTO = {
  id: string;
  frequency: RecurFrequency;
  interval: number;
  daysOfWeek: number[];
  dayOfMonth: number | null;
  monthOfYear: number | null;
  startDate: string;
  endDate: string | null;
  maxOccurrences: number | null;
  occurrenceCount: number;
  nextRunAt: string;
  timezone: string;
  createdAt: string;
  updatedAt: string;
};

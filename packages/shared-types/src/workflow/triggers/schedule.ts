import { configField, defineTrigger } from "../define.js";
import { ScheduleConfigSchema, type ScheduleConfig } from "../schedule.js";
import { surface } from "./common.js";

// The schedule trigger (contracts/catalogue.md "Other triggers"). Item: none.
//
// Its config is the schedule of schedule.ts, so the trigger and the tick read the
// same rule. There is no filter: the tick decides when it fires (R9). The
// condition field and placeholder `schedule.time` is the occurrence's time.

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

function describeSchedule(config: ScheduleConfig): string {
  const zone = config.timeZone;
  switch (config.frequency) {
    case "daily":
      return `Every day at ${config.time} (${zone})`;
    case "weekdays":
      return `Every weekday at ${config.time} (${zone})`;
    case "weekly": {
      const names = config.days.map((day) => WEEKDAY_NAMES[day] ?? "").join(", ");
      return `Every ${names} at ${config.time} (${zone})`;
    }
    case "monthly":
      return `On day ${config.dayOfMonth} of each month at ${config.time} (${zone})`;
  }
}

export const scheduleTrigger = defineTrigger({
  type: "schedule",
  label: "On a schedule",
  category: "schedule",
  itemKind: "none",
  configSchema: ScheduleConfigSchema,
  configFields: [
    // `schedule` is one picker that edits all of these keys together.
    configField("frequency", "How often", "schedule", true),
    configField("time", "Time", "schedule", true),
    configField("timeZone", "Time zone", "schedule", true),
    configField("days", "Days of the week", "schedule", false),
    configField("dayOfMonth", "Day of the month", "schedule", false),
  ],
  ...surface([{ path: "schedule.time", label: "Scheduled time", kind: "text" }]),
  matches: () => true,
  describe: describeSchedule,
  firesFrom: ["schedule tick (R9)"],
});

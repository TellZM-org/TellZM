import { describe, it, expect } from "vitest";
import { workflowV2 } from "@axon/shared-types";

// Transitions used below (2026):
// - Europe/London: spring forward Sun 29 Mar, 01:00 UTC; fall back Sun 25 Oct, 01:00 UTC.
// - America/New_York: spring forward Sun 8 Mar, 07:00 UTC; fall back Sun 1 Nov, 06:00 UTC.
// - Asia/Riyadh: UTC+3 all year.

type ScheduleConfig = workflowV2.ScheduleConfig;

function next(config: ScheduleConfig, after: string): string {
  return workflowV2.nextOccurrence(config, new Date(after)).toISOString();
}

describe("schedule config", () => {
  it("accepts each frequency", () => {
    const valid: unknown[] = [
      { frequency: "daily", time: "09:00", timeZone: "Europe/London" },
      { frequency: "weekdays", time: "18:30", timeZone: "Asia/Riyadh" },
      { frequency: "weekly", days: [1, 5], time: "08:00", timeZone: "America/New_York" },
      { frequency: "monthly", dayOfMonth: 31, time: "00:00", timeZone: "UTC" },
    ];
    for (const config of valid) {
      expect(workflowV2.ScheduleConfigSchema.safeParse(config).success).toBe(true);
    }
  });

  it("refuses a weekly schedule with no days, and a day number out of range", () => {
    expect(
      workflowV2.ScheduleConfigSchema.safeParse({ frequency: "weekly", days: [], time: "09:00", timeZone: "UTC" })
        .success,
    ).toBe(false);
    expect(
      workflowV2.ScheduleConfigSchema.safeParse({ frequency: "weekly", days: [7], time: "09:00", timeZone: "UTC" })
        .success,
    ).toBe(false);
  });

  it("refuses a day of the month outside 1 to 31", () => {
    expect(
      workflowV2.ScheduleConfigSchema.safeParse({ frequency: "monthly", dayOfMonth: 0, time: "09:00", timeZone: "UTC" })
        .success,
    ).toBe(false);
  });

  it("refuses a time that is not 24-hour HH:mm", () => {
    expect(workflowV2.ScheduleConfigSchema.safeParse({ frequency: "daily", time: "25:00", timeZone: "UTC" }).success).toBe(
      false,
    );
    expect(workflowV2.ScheduleConfigSchema.safeParse({ frequency: "daily", time: "9:00", timeZone: "UTC" }).success).toBe(
      false,
    );
  });

  it("refuses an unknown time zone", () => {
    expect(workflowV2.isValidTimeZone("Europe/London")).toBe(true);
    expect(workflowV2.isValidTimeZone("Mars/Olympus")).toBe(false);
    expect(
      workflowV2.ScheduleConfigSchema.safeParse({ frequency: "daily", time: "09:00", timeZone: "Mars/Olympus" }).success,
    ).toBe(false);
  });
});

describe("nextOccurrence: basics", () => {
  it("returns the next time of day in a fixed-offset zone", () => {
    const config: ScheduleConfig = { frequency: "daily", time: "09:00", timeZone: "Asia/Riyadh" };
    // 09:00 Riyadh is 06:00 UTC.
    expect(next(config, "2026-12-17T10:00:00Z")).toBe("2026-12-18T06:00:00.000Z");
  });

  it("is strictly after the given instant", () => {
    const config: ScheduleConfig = { frequency: "daily", time: "09:00", timeZone: "Asia/Riyadh" };
    expect(next(config, "2026-12-18T06:00:00Z")).toBe("2026-12-19T06:00:00.000Z");
  });

  it("skips the weekend for weekdays (18 Dec 2026 is a Friday)", () => {
    const config: ScheduleConfig = { frequency: "weekdays", time: "09:00", timeZone: "Europe/London" };
    expect(next(config, "2026-12-18T10:00:00Z")).toBe("2026-12-21T09:00:00.000Z");
  });

  it("runs on the chosen weekday (1 = Monday)", () => {
    const config: ScheduleConfig = { frequency: "weekly", days: [1], time: "09:00", timeZone: "UTC" };
    // Thursday 17 Dec 2026 at 10:00 UTC.
    expect(next(config, "2026-12-17T10:00:00Z")).toBe("2026-12-21T09:00:00.000Z");
  });

  it("refuses an invalid 'after' date", () => {
    const config: ScheduleConfig = { frequency: "daily", time: "09:00", timeZone: "UTC" };
    expect(() => workflowV2.nextOccurrence(config, new Date("not a date"))).toThrow(RangeError);
  });
});

describe("nextOccurrence: daylight saving in Europe/London", () => {
  const config: ScheduleConfig = { frequency: "daily", time: "01:30", timeZone: "Europe/London" };

  it("spring forward: 01:30 does not exist, so the run goes to 02:00 BST (01:00 UTC)", () => {
    expect(next(config, "2026-03-28T12:00:00Z")).toBe("2026-03-29T01:00:00.000Z");
  });

  it("spring forward: the day after runs at 01:30 BST (00:30 UTC)", () => {
    expect(next(config, "2026-03-29T01:00:00Z")).toBe("2026-03-30T00:30:00.000Z");
  });

  it("fall back: 01:30 happens twice; the run happens once, at the first", () => {
    expect(next(config, "2026-10-24T12:00:00Z")).toBe("2026-10-25T00:30:00.000Z");
  });

  it("fall back: after the first run, the repeated 01:30 does not run again", () => {
    expect(next(config, "2026-10-25T00:30:00Z")).toBe("2026-10-26T01:30:00.000Z");
  });
});

describe("nextOccurrence: daylight saving in America/New_York", () => {
  it("spring forward: 02:30 does not exist, so the run goes to 03:00 EDT (07:00 UTC)", () => {
    const config: ScheduleConfig = { frequency: "daily", time: "02:30", timeZone: "America/New_York" };
    expect(next(config, "2026-03-07T12:00:00Z")).toBe("2026-03-08T07:00:00.000Z");
  });

  it("fall back: 01:30 happens twice; the run happens once, at the first", () => {
    const config: ScheduleConfig = { frequency: "daily", time: "01:30", timeZone: "America/New_York" };
    expect(next(config, "2026-10-31T12:00:00Z")).toBe("2026-11-01T05:30:00.000Z");
    expect(next(config, "2026-11-01T05:30:00Z")).toBe("2026-11-02T06:30:00.000Z");
  });
});

describe("nextOccurrence: Asia/Riyadh has no daylight saving", () => {
  it("keeps the same offset across the spring and autumn change dates", () => {
    const config: ScheduleConfig = { frequency: "daily", time: "09:00", timeZone: "Asia/Riyadh" };
    expect(next(config, "2026-03-28T12:00:00Z")).toBe("2026-03-29T06:00:00.000Z");
    expect(next(config, "2026-10-24T12:00:00Z")).toBe("2026-10-25T06:00:00.000Z");
  });
});

describe("nextOccurrence: month ends and the 31st", () => {
  it("a monthly 31st runs on the last day of a shorter month (28 Feb 2026)", () => {
    const config: ScheduleConfig = { frequency: "monthly", dayOfMonth: 31, time: "09:00", timeZone: "Europe/London" };
    expect(next(config, "2026-01-31T12:00:00Z")).toBe("2026-02-28T09:00:00.000Z");
  });

  it("then returns to the 31st in a month that has one (31 Mar 2026, BST)", () => {
    const config: ScheduleConfig = { frequency: "monthly", dayOfMonth: 31, time: "09:00", timeZone: "Europe/London" };
    expect(next(config, "2026-02-28T09:00:00Z")).toBe("2026-03-31T08:00:00.000Z");
  });

  it("uses the 29th in a leap February", () => {
    const config: ScheduleConfig = { frequency: "monthly", dayOfMonth: 31, time: "09:00", timeZone: "UTC" };
    expect(next(config, "2028-02-01T00:00:00Z")).toBe("2028-02-29T09:00:00.000Z");
  });

  it("a 30th in February runs on the 28th", () => {
    const config: ScheduleConfig = { frequency: "monthly", dayOfMonth: 30, time: "09:00", timeZone: "UTC" };
    expect(next(config, "2026-02-01T00:00:00Z")).toBe("2026-02-28T09:00:00.000Z");
  });
});

describe("calendar helpers", () => {
  it("rejects a day that does not exist", () => {
    expect(workflowV2.parseIsoDay("2026-02-30")).toBeNull();
    expect(workflowV2.parseIsoDay("2026-02-28")).toEqual({ year: 2026, month: 2, day: 28 });
    expect(workflowV2.parseIsoDay("2026-2-8")).toBeNull();
  });

  it("adds months and clamps to the end of the month", () => {
    expect(workflowV2.addCalendarMonths({ year: 2026, month: 1, day: 31 }, 1)).toEqual({ year: 2026, month: 2, day: 28 });
    expect(workflowV2.addCalendarMonths({ year: 2028, month: 1, day: 31 }, 1)).toEqual({ year: 2028, month: 2, day: 29 });
    expect(workflowV2.addCalendarMonths({ year: 2026, month: 12, day: 15 }, 1)).toEqual({ year: 2027, month: 1, day: 15 });
  });

  it("gives the calendar day of an instant in a zone", () => {
    const instant = new Date("2026-12-16T23:30:00Z");
    expect(workflowV2.isoDayInZone(instant, "UTC")).toBe("2026-12-16");
    expect(workflowV2.isoDayInZone(instant, "Asia/Riyadh")).toBe("2026-12-17");
    expect(workflowV2.isoDayInZone(instant, "America/New_York")).toBe("2026-12-16");
  });
});

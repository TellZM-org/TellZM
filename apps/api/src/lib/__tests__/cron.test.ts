import { describe, expect, it } from "vitest";
import { nextCronRun } from "../cron.js";

const next = (expression: string, after: string, zone = "UTC") => nextCronRun(expression, zone, new Date(after))?.toISOString().slice(0, 16) ?? null;

describe("the next run of a cron expression", () => {
  it.each([
    // 2027-01-01 is a Friday.
    ["0 9 * * 1", "2027-01-01T00:00:00Z", "2027-01-04T09:00"],
    ["0 9 * * 1", "2027-01-04T09:00:00Z", "2027-01-11T09:00"],
    ["0 9 * * MON-FRI", "2027-01-01T09:00:30Z", "2027-01-04T09:00"],
    ["0 9 * * 7", "2027-01-01T00:00:00Z", "2027-01-03T09:00"],
    ["*/15 8-9 * * *", "2027-01-01T08:50:00Z", "2027-01-01T09:00"],
    ["5/20 * * * *", "2027-01-01T08:46:00Z", "2027-01-01T09:05"],
    ["0 0 1 jan,JUL *", "2027-01-01T00:00:00Z", "2027-07-01T00:00"],
    ["30 6 31 * *", "2027-02-01T00:00:00Z", "2027-03-31T06:30"],
    ["0 0 29 2 *", "2027-01-01T00:00:00Z", "2028-02-29T00:00"],
    // A day of the month and a day of the week: either of them.
    ["0 0 15 * 1", "2027-01-01T00:00:00Z", "2027-01-04T00:00"],
    ["0 0 15 * 1", "2027-01-11T00:00:00Z", "2027-01-15T00:00"],
    ["0 0 */2 * 1", "2027-01-01T00:00:00Z", "2027-01-11T00:00"],
  ])("%s after %s is %s", (expression, after, expected) => {
    expect(next(expression, after)).toBe(expected);
  });

  it("is meant in the time zone of the schedule", () => {
    expect(next("0 9 * * *", "2027-01-01T05:00:00Z", "Asia/Riyadh")).toBe("2027-01-01T06:00");
    expect(next("0 9 * * *", "2027-01-01T06:00:00Z", "Asia/Riyadh")).toBe("2027-01-02T06:00");
    // The day is another one there already.
    expect(next("0 1 2 * *", "2027-01-01T21:30:00Z", "Asia/Riyadh")).toBe("2027-01-01T22:00");
  });

  it("runs once when the clocks change", () => {
    // London, 28 March 2027: 01:00 becomes 02:00. 31 October 2027: 02:00 becomes 01:00.
    expect(next("30 1 * * *", "2027-03-27T12:00:00Z", "Europe/London")).toBe("2027-03-28T01:00");
    expect(next("30 1 * * *", "2027-03-28T01:00:00Z", "Europe/London")).toBe("2027-03-29T00:30");
    expect(next("30 1 * * *", "2027-10-30T12:00:00Z", "Europe/London")).toBe("2027-10-31T00:30");
    expect(next("30 1 * * *", "2027-10-31T00:30:00Z", "Europe/London")).toBe("2027-11-01T01:30");
  });

  it("is nothing for what is no expression, no time zone or no day", () => {
    for (const wrong of ["", "weekly", "0 9 * *", "0 9 * * * *", "60 9 * * *", "0 24 * * *", "0 9 0 * *", "0 9 * 13 *", "0 9 * * 8", "*/0 * * * *", "9-8 * * * *", "*-5 * * * *", "1,,2 * * * *", "0 9 30 2 *"]) {
      expect(next(wrong, "2027-01-01T00:00:00Z"), wrong).toBeNull();
    }
    expect(next("0 9 * * *", "2027-01-01T00:00:00Z", "Mars/Olympus")).toBeNull();
  });
});

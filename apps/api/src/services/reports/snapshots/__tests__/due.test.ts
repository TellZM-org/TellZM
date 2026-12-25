import { describe, expect, it } from "vitest";
import { dateToDay, dayToDate, decideDue, nextRun, replan } from "../due.js";

const at = (iso: string) => new Date(iso);
const daily = (zone: string, planned: string, now: string) => decideDue("daily", zone, at(planned), at(now));

describe("the next planned time", () => {
  it.each([
    ["daily", "UTC", "2026-03-10T12:00:00Z", "2026-03-11T00:00:00.000Z"],
    ["daily", "Asia/Riyadh", "2026-03-10T21:30:00Z", "2026-03-11T21:00:00.000Z"],
    ["daily", "America/New_York", "2026-03-10T03:30:00Z", "2026-03-10T04:00:00.000Z"],
    ["weekly", "UTC", "2026-03-10T12:00:00Z", "2026-03-16T00:00:00.000Z"],
    // Exactly at the start of a Monday: the next one, never the same twice.
    ["weekly", "UTC", "2026-03-16T00:00:00Z", "2026-03-23T00:00:00.000Z"],
  ] as const)("%s in %s after %s is %s", (frequency, zone, after, expected) => {
    expect(nextRun(frequency, zone, at(after)).toISOString()).toBe(expected);
  });

  it.each([
    ["Europe/London", "2026-03-27T12:00:00Z", 5],
    ["America/New_York", "2026-10-30T12:00:00Z", 5],
  ])("gives each day once over a clock change in %s", (zone, start, days) => {
    let now = at(start);
    const seen: string[] = [];
    for (let i = 0; i < days; i++) {
      now = nextRun("daily", zone, now);
      seen.push(decideDue("daily", zone, now, now).day!);
    }
    expect(new Set(seen).size).toBe(days);
    expect(Date.parse(seen.at(-1)!) - Date.parse(seen[0]!)).toBe((days - 1) * 86_400_000);
  });
});

describe("what is due", () => {
  it("is nothing before the planned time", () => {
    expect(daily("UTC", "2026-05-02T00:00:00Z", "2026-05-01T23:59:00Z")).toMatchObject({ day: null, missed: 0 });
  });
  it("is the planned day, also hours late", () => {
    expect(daily("UTC", "2026-05-02T00:00:00Z", "2026-05-02T23:00:00Z")).toEqual({ day: "2026-05-02", missed: 0, nextRunAt: at("2026-05-02T00:00:00Z") });
  });
  it("counts the days that ended and saves only today", () => {
    expect(daily("Asia/Tokyo", "2026-05-01T15:00:00Z", "2026-05-04T16:00:00Z")).toEqual({ day: "2026-05-05", missed: 3, nextRunAt: at("2026-05-04T15:00:00Z") });
  });
  it("weekly: a Monday that ended is a gap until the next Monday", () => {
    expect(decideDue("weekly", "UTC", at("2026-05-04T00:00:00Z"), at("2026-05-05T00:10:00Z"))).toEqual({ day: null, missed: 1, nextRunAt: at("2026-05-11T00:00:00Z") });
  });
  it("the first snapshot of weekly saving is taken on the day it is turned on", () => {
    const wednesday = at("2026-05-06T10:00:00Z");
    expect(decideDue("weekly", "UTC", wednesday, wednesday)).toMatchObject({ day: "2026-05-06", missed: 0 });
  });
});

describe("a change of the settings", () => {
  const sunday = new Date("2026-05-03T18:00:00Z"); // 14:00 on Sunday in New York, 03:00 on Monday in Tokyo.
  it("to a zone that is already in the next planned day makes that day due now", () => {
    expect(replan("America/New_York", "weekly", "Asia/Tokyo", sunday)).toEqual(sunday);
    expect(replan("America/New_York", "daily", "Asia/Tokyo", sunday)).toEqual(sunday);
  });
  it("repairs a schedule whose zone is no longer known", () => {
    expect(replan("Mars/Olympus", "daily", "UTC", sunday)).toEqual(new Date("2026-05-04T00:00:00Z"));
  });
  it("otherwise plans the next day of the new zone", () => {
    const saturday = new Date("2026-05-02T18:00:00Z"); // Sunday in Tokyo, which weekly saving does not plan.
    expect(replan("America/New_York", "weekly", "Asia/Tokyo", saturday)).toEqual(new Date("2026-05-03T15:00:00Z"));
    expect(replan("Asia/Tokyo", "daily", "America/New_York", sunday)).toEqual(new Date("2026-05-04T04:00:00Z"));
    expect(replan("UTC", "weekly", "UTC", sunday)).toEqual(new Date("2026-05-04T00:00:00Z"));
  });
});

it("writes a day as 00:00 UTC and reads it back", () => {
  expect(dateToDay(dayToDate("2026-12-31"))).toBe("2026-12-31");
});

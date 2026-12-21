import { describe, it, expect } from "vitest";
import { workflowV2 } from "@axon/shared-types";

// Cases added after the independent review of brief 01 (delta 01b).

const schedule = (input: unknown) => workflowV2.ScheduleConfigSchema.parse(input);
const at = (iso: string) => new Date(iso);

describe("isValidTimeZone: IANA names only", () => {
  it("rejects offsets, lower-case abbreviations and lower-case utc", () => {
    expect(workflowV2.isValidTimeZone("+05:00")).toBe(false);
    expect(workflowV2.isValidTimeZone("est")).toBe(false);
    expect(workflowV2.isValidTimeZone("utc")).toBe(false);
  });

  it("accepts UTC, GMT and IANA names, including aliases an allow-list would refuse", () => {
    expect(workflowV2.isValidTimeZone("UTC")).toBe(true);
    expect(workflowV2.isValidTimeZone("GMT")).toBe(true);
    expect(workflowV2.isValidTimeZone("Europe/London")).toBe(true);
    expect(workflowV2.isValidTimeZone("Asia/Kolkata")).toBe(true);
    expect(workflowV2.isValidTimeZone("America/Argentina/Buenos_Aires")).toBe(true);
    expect(workflowV2.isValidTimeZone("Etc/GMT+5")).toBe(true);
  });

  it("refuses a well-shaped name the runtime does not know", () => {
    expect(workflowV2.isValidTimeZone("Mars/Olympus")).toBe(false);
  });
});

describe("nextOccurrence across DST changes", () => {
  it("weekly on Sunday, London, on the spring-forward day: 01:30 does not exist, the transition instant is used", () => {
    const config = schedule({ frequency: "weekly", days: [0], time: "01:30", timeZone: "Europe/London" });
    expect(workflowV2.nextOccurrence(config, at("2026-03-22T12:00:00Z")).toISOString()).toBe("2026-03-29T01:00:00.000Z");
  });

  it("weekly on Sunday, London, on the fall-back day: 01:30 happens twice, the earlier instant is used", () => {
    const config = schedule({ frequency: "weekly", days: [0], time: "01:30", timeZone: "Europe/London" });
    expect(workflowV2.nextOccurrence(config, at("2026-10-18T12:00:00Z")).toISOString()).toBe("2026-10-25T00:30:00.000Z");
  });

  it("monthly on the 29th, London, 01:30 in the gap of March", () => {
    const config = schedule({ frequency: "monthly", dayOfMonth: 29, time: "01:30", timeZone: "Europe/London" });
    expect(workflowV2.nextOccurrence(config, at("2026-02-28T12:00:00Z")).toISOString()).toBe("2026-03-29T01:00:00.000Z");
  });

  it("weekly on Sunday, New York, 02:30 in the gap of 8 March 2026", () => {
    const config = schedule({ frequency: "weekly", days: [0], time: "02:30", timeZone: "America/New_York" });
    expect(workflowV2.nextOccurrence(config, at("2026-03-01T12:00:00Z")).toISOString()).toBe("2026-03-08T07:00:00.000Z");
  });

  it("Australia/Lord_Howe, daily 02:15: the 30-minute change on 4 October 2026 puts 02:15 in the gap", () => {
    const config = schedule({ frequency: "daily", time: "02:15", timeZone: "Australia/Lord_Howe" });
    expect(workflowV2.nextOccurrence(config, at("2026-10-03T12:00:00Z")).toISOString()).toBe("2026-10-03T15:30:00.000Z");
  });

  it("Australia/Lord_Howe, daily 01:45: on 4 April 2026 the earlier instant is taken, and a repeat of the same instant is not returned again", () => {
    const config = schedule({ frequency: "daily", time: "01:45", timeZone: "Australia/Lord_Howe" });
    expect(workflowV2.nextOccurrence(config, at("2026-04-03T12:00:00Z")).toISOString()).toBe("2026-04-03T14:45:00.000Z");
    expect(workflowV2.nextOccurrence(config, at("2026-04-04T14:45:00Z")).toISOString()).toBe("2026-04-05T15:15:00.000Z");
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { dateText } from "@axon/shared-types";
import { inputToMoment, momentToInput } from "../helpers/moment-input";

afterEach(() => vi.unstubAllEnvs());

describe.each([
  ["UTC", "2026-06-15T20:00:00.000Z", "2026-12-15T20:00:00.000Z"],
  ["Asia/Riyadh", "2026-06-15T17:00:00.000Z", "2026-12-15T17:00:00.000Z"],
  // Another hour in summer than in winter: the day of the value counts, not today.
  ["America/New_York", "2026-06-16T00:00:00.000Z", "2026-12-16T01:00:00.000Z"],
])("in %s", (zone, summer, winter) => {
  it("8 in the evening stays 8 in the evening", () => {
    vi.stubEnv("TZ", zone);
    expect(inputToMoment("2026-06-15T20:00")).toBe(summer);
    expect(inputToMoment("2026-12-15T20:00")).toBe(winter);
    expect(momentToInput(summer)).toBe("2026-06-15T20:00");
    expect(momentToInput(winter)).toBe("2026-12-15T20:00");
  });

  it("a day stays the same day", () => {
    vi.stubEnv("TZ", zone);
    expect(dateText("date", "2026-06-15")).toContain("15");
    expect(dateText("date", "2026-06-15T00:00:00.000Z")).toContain("15");
  });
});

it("an empty box and a broken value are empty", () => {
  expect(inputToMoment("")).toBeNull();
  expect(momentToInput(null)).toBe("");
  expect(momentToInput("soon")).toBe("");
});

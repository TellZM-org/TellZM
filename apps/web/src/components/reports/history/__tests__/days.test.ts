import { describe, expect, it } from "vitest";
import { dayMs, daysAgo, lineOf } from "../days";

const ok = (day: string, value = 1) => ({ day: `2026-05-${day}`, status: "ok" as const, value });
const weekly = (day: string) => ({ ...ok(day), weekly: true as const });
/** The days of the line; a break is "|". */
const drawn = (points: Parameters<typeof lineOf>[0]) =>
  lineOf(points).map((p) => (p.value === null ? "|" : new Date(p.at).toISOString().slice(8, 10))).join(" ");

describe("the line of saved values", () => {
  it("breaks where a day is missing", () => {
    expect(drawn([ok("01"), ok("02"), ok("05"), ok("06")])).toBe("01 02 | 05 06");
    // Also when no saved day has a neighbour, and when the days are a week apart.
    expect(drawn([ok("01"), ok("03"), ok("05")])).toBe("01 | 03 | 05");
    expect(drawn([ok("04"), ok("11")])).toBe("04 | 11");
  });
  it("breaks at a hidden or failed day and never draws a zero for it", () => {
    expect(drawn([ok("01"), { day: "2026-05-02", status: "hidden" }, ok("03")])).toBe("01 | 03");
    expect(lineOf([ok("01", 0)])).toEqual([{ at: dayMs("2026-05-01"), value: 0 }]);
  });
  it("joins weekly figures, and breaks where a Monday is missing", () => {
    expect(drawn([weekly("04"), weekly("11"), weekly("25")])).toBe("04 11 | 25");
    // Saved once by hand on a Tuesday between two Mondays.
    expect(drawn([weekly("04"), weekly("05"), weekly("11")])).toBe("04 05 11");
  });
  it("joins the weekly figures from before saving became daily", () => {
    expect(drawn([weekly("04"), weekly("11"), ok("12"), ok("13"), ok("15")])).toBe("04 11 12 13 | 15");
  });
});

it("counts days back in UTC", () => {
  expect(daysAgo(30, Date.parse("2026-03-10T23:30:00Z"))).toBe("2026-02-08");
});

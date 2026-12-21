import { expect, it } from "vitest";
import { dayInView, fetchRangeFromState, visibleRangeFromState } from "../calendar.store";

it("asks for every day that the month view shows, also those of the months beside it", () => {
  expect(fetchRangeFromState("month", "2026-09-01")).toEqual({ from: "2026-08-30", to: "2026-10-10" });
  // A month that begins on a Sunday.
  expect(fetchRangeFromState("month", "2026-02-15")).toEqual({ from: "2026-02-01", to: "2026-03-14" });
});

it("the month itself stays the month", () => {
  expect(visibleRangeFromState("month", "2026-09-17")).toEqual({ from: "2026-09-01", to: "2026-09-30" });
  expect(dayInView("month", "2020-09-01")).toBe("2020-09-01");
});

it("a week and a year are asked for as they are shown", () => {
  expect(fetchRangeFromState("week", "2026-09-17")).toEqual({ from: "2026-09-17", to: "2026-09-23" });
  expect(fetchRangeFromState("year", "2026-09-17")).toEqual({ from: "2026-01-01", to: "2026-12-31" });
});

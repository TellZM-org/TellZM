// @vitest-environment node
import { describe, it, expect, beforeEach, vi } from "vitest";
import { dayInView, useCalendarStore } from "../calendar.store";

describe("calendar store — T086 goToday and month navigation", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-15T12:00:00Z"));
    useCalendarStore.setState({
      viewMode: "month",
      cursorDate: "2026-01-01",
      selectedEntryId: null,
    });
  });

  it("goToday in week view sets cursor to today's date, not the first of the month", () => {
    useCalendarStore.setState({ viewMode: "week", cursorDate: "2026-02-01" });
    useCalendarStore.getState().goToday();
    expect(useCalendarStore.getState().cursorDate).toBe("2026-03-15");
  });

  it("goToday in month view snaps to the first of the current month", () => {
    useCalendarStore.getState().goToday();
    expect(useCalendarStore.getState().cursorDate).toBe("2026-03-01");
  });

  it("goNext month from Jan 31 does not skip February", () => {
    useCalendarStore.setState({ viewMode: "month", cursorDate: "2026-01-31" });
    useCalendarStore.getState().goNext();
    expect(useCalendarStore.getState().cursorDate).toBe("2026-02-01");
  });

  it.each([
    ["a month that contains today opens on today", "month", "2026-03-01", "2026-03-15"],
    ["a day the person chose is kept", "month", "2026-03-20", "2026-03-20"],
    ["another month opens on its first day", "month", "2026-01-01", "2026-01-01"],
    ["a year that contains today opens on today", "year", "2026-01-01", "2026-03-15"],
  ] as const)("changing to the week view: %s", (_case, viewMode, cursorDate, expected) => {
    useCalendarStore.setState({ viewMode, cursorDate });
    useCalendarStore.getState().setViewMode("week");
    expect(useCalendarStore.getState().cursorDate).toBe(expected);
  });

  it("going to the month and back keeps the week", () => {
    useCalendarStore.setState({ viewMode: "week", cursorDate: "2026-05-11" });
    useCalendarStore.getState().setViewMode("month");
    useCalendarStore.getState().setViewMode("week");
    expect(useCalendarStore.getState().cursorDate).toBe("2026-05-11");
  });

  it("a new event starts on today when today is in view, else on the day looked at", () => {
    expect(dayInView("week", "2026-03-12")).toBe("2026-03-15");
    expect(dayInView("week", "2026-05-11")).toBe("2026-05-11");
  });
});

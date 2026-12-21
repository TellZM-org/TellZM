import { describe, expect, it } from "vitest";
import { expandRecurringEvents } from "../recurrence.service.js";
import type {
  CalendarEvent,
  CalendarEventOverride,
  SubCalendar,
} from "@axon/shared-types";

const SUB: SubCalendar = {
  id: "sc1",
  workspaceId: "ws1",
  createdById: "u1",
  name: "Seasonality",
  description: null,
  color: "#FBBF24",
  scope: "WORKSPACE",
  isArchived: false,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
  deletedById: null,
};

const subsById = { sc1: SUB };

function event(overrides: Partial<CalendarEvent>): CalendarEvent {
  return {
    id: "ev1",
    subCalendarId: "sc1",
    createdById: "u1",
    title: "Event",
    description: null,
    colorOverride: null,
    allDay: true,
    startDate: "2026-05-01",
    endDate: null,
    startTime: null,
    endTime: null,
    recurrenceType: "NONE",
    seriesEndDate: null,
    parentEventId: null,
    createdAt: "2026-04-29T00:00:00.000Z",
    updatedAt: "2026-04-29T00:00:00.000Z",
    deletedAt: null,
    deletedById: null,
    ...overrides,
  };
}

describe("expandRecurringEvents — non-recurring", () => {
  it("returns the event when its date is inside the range", () => {
    const out = expandRecurringEvents({
      events: [event({ startDate: "2026-05-15" })],
      overrides: [],
      subCalendarsById: subsById,
      from: "2026-05-01",
      to: "2026-05-31",
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.startDate).toBe("2026-05-15");
    expect(out[0]!.recurrence).toBeUndefined();
  });

  it("returns the event for a multi-day period that overlaps the range", () => {
    const out = expandRecurringEvents({
      events: [event({ startDate: "2026-04-25", endDate: "2026-05-05" })],
      overrides: [],
      subCalendarsById: subsById,
      from: "2026-05-01",
      to: "2026-05-31",
    });
    expect(out).toHaveLength(1);
    expect(out[0]!.startDate).toBe("2026-04-25");
    expect(out[0]!.endDate).toBe("2026-05-05");
  });

  it("excludes events entirely outside the range", () => {
    const out = expandRecurringEvents({
      events: [event({ startDate: "2025-12-15" })],
      overrides: [],
      subCalendarsById: subsById,
      from: "2026-05-01",
      to: "2026-05-31",
    });
    expect(out).toHaveLength(0);
  });

  it("skips soft-deleted events", () => {
    const out = expandRecurringEvents({
      events: [event({ deletedAt: "2026-01-01T00:00:00.000Z" })],
      overrides: [],
      subCalendarsById: subsById,
      from: "2026-05-01",
      to: "2026-05-31",
    });
    expect(out).toHaveLength(0);
  });
});

describe("expandRecurringEvents — Gregorian-yearly", () => {
  it("yields one occurrence per visible year", () => {
    const out = expandRecurringEvents({
      events: [
        event({
          id: "ny",
          title: "New Year's Day",
          startDate: "2020-01-01",
          recurrenceType: "GREGORIAN_YEARLY",
        }),
      ],
      overrides: [],
      subCalendarsById: subsById,
      from: "2026-01-01",
      to: "2030-12-31",
    });
    expect(out.map((e) => e.startDate)).toEqual([
      "2026-01-01",
      "2027-01-01",
      "2028-01-01",
      "2029-01-01",
      "2030-01-01",
    ]);
    expect(out.every((e) => e.recurrence?.type === "GREGORIAN_YEARLY")).toBe(true);
    expect(out.every((e) => e.recurrence?.originalEventId === "ny")).toBe(true);
  });

  it("respects seriesEndDate (clipped after the cutoff)", () => {
    const out = expandRecurringEvents({
      events: [
        event({
          startDate: "2020-01-01",
          recurrenceType: "GREGORIAN_YEARLY",
          seriesEndDate: "2027-12-31",
        }),
      ],
      overrides: [],
      subCalendarsById: subsById,
      from: "2026-01-01",
      to: "2030-12-31",
    });
    expect(out.map((e) => e.startDate)).toEqual(["2026-01-01", "2027-01-01"]);
  });
});

describe("expandRecurringEvents — Hijri-yearly", () => {
  it("Ramadan event seeded at 1 Ramadan 1447 expands correctly — 6 starts in 2026-2030 because the Hijri year is ~11 days shorter, so 2030 contains TWO 1-Ramadan starts", () => {
    const out = expandRecurringEvents({
      events: [
        event({
          id: "ramadan",
          title: "Ramadan",
          startDate: "2026-02-18", // 1 Ramadan 1447
          endDate: "2026-03-19",   // last day of Ramadan 1447
          recurrenceType: "HIJRI_YEARLY",
        }),
      ],
      overrides: [],
      subCalendarsById: subsById,
      from: "2026-01-01",
      to: "2030-12-31",
    });
    // 5-year window contains 6 occurrences: starts in 2030 land both at the
    // start (Jan 5) AND the end (Dec 26) of the Gregorian year — this is the
    // expected ~33-year double-occurrence behaviour for any Hijri-yearly event.
    expect(out.map((e) => e.startDate)).toEqual([
      "2026-02-18",
      "2027-02-08",
      "2028-01-28",
      "2029-01-16",
      "2030-01-05",
      "2030-12-26",
    ]);
    // The end-date span (29 days) is preserved on every occurrence
    for (const e of out) {
      const start = Date.parse(e.startDate);
      const end = Date.parse(e.endDate!);
      expect(Math.round((end - start) / 86_400_000)).toBe(29);
    }
  });
});

describe("expandRecurringEvents — overrides", () => {
  it("suppresses a single occurrence when override.suppressed=true", () => {
    const overrides: CalendarEventOverride[] = [
      {
        id: "ov1",
        calendarEventId: "yearly",
        occurrenceDate: "2027-01-01",
        suppressed: true,
        overridePayload: null,
        createdById: "u1",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const out = expandRecurringEvents({
      events: [
        event({
          id: "yearly",
          startDate: "2020-01-01",
          recurrenceType: "GREGORIAN_YEARLY",
        }),
      ],
      overrides,
      subCalendarsById: subsById,
      from: "2026-01-01",
      to: "2028-12-31",
    });
    expect(out.map((e) => e.startDate)).toEqual(["2026-01-01", "2028-01-01"]);
  });

  it("applies a partial overridePayload to a single occurrence only", () => {
    const overrides: CalendarEventOverride[] = [
      {
        id: "ov1",
        calendarEventId: "yearly",
        occurrenceDate: "2027-01-01",
        suppressed: false,
        overridePayload: { title: "Special edition", colorOverride: "#34D399" },
        createdById: "u1",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ];
    const out = expandRecurringEvents({
      events: [
        event({
          id: "yearly",
          title: "Anniversary",
          startDate: "2020-01-01",
          recurrenceType: "GREGORIAN_YEARLY",
        }),
      ],
      overrides,
      subCalendarsById: subsById,
      from: "2026-01-01",
      to: "2028-12-31",
    });
    expect(out).toHaveLength(3);
    expect(out[0]!.title).toBe("Anniversary");
    expect(out[1]!.title).toBe("Special edition");
    expect(out[1]!.color).toBe("#34D399");
    expect(out[2]!.title).toBe("Anniversary");
  });
});

describe("expandRecurringEvents — sorting", () => {
  it("sorts entries by startDate then title", () => {
    const out = expandRecurringEvents({
      events: [
        event({ id: "b", title: "Banana", startDate: "2026-05-15" }),
        event({ id: "a", title: "Apple", startDate: "2026-05-15" }),
        event({ id: "c", title: "Cherry", startDate: "2026-05-10" }),
      ],
      overrides: [],
      subCalendarsById: subsById,
      from: "2026-05-01",
      to: "2026-05-31",
    });
    expect(out.map((e) => e.title)).toEqual(["Cherry", "Apple", "Banana"]);
  });
});

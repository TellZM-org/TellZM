import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { CalendarEntry } from "@axon/shared-types";
import { WeekView } from "../WeekView";

vi.mock("../EventBlock", () => ({
  EventBlock: ({ entry }: { entry: { title: string } }) => <span>{entry.title}</span>,
}));

afterEach(cleanup);

describe("WeekView all-day row", () => {
  it("shows timed entries in the hour grid and all-day titles inside the shared week grid", () => {
    const entries: CalendarEntry[] = [
      {
        id: "a1",
        kind: "routine_run",
        title: "Long all-day title that should truncate in its column",
        startDate: "2026-05-12",
        endDate: "2026-05-12",
        allDay: true,
        link: "#",
        sourceId: "r1",
        color: "#7C6FF7",
        icon: "routine",
      },
      {
        id: "t1",
        kind: "routine_run",
        title: "Morning standup",
        startDate: "2026-05-12",
        endDate: null,
        allDay: false,
        startTime: "09:30",
        link: "#",
        sourceId: "r2",
        color: "#7C6FF7",
        icon: "routine",
      },
    ];
    const { container } = render(
      <WeekView cursorDate="2026-05-12" entries={entries} />,
    );
    expect(screen.getByText(/Long all-day title/)).toBeTruthy();
    expect(screen.getByText("Morning standup")).toBeTruthy();
    const grids = Array.from(container.querySelectorAll(".grid")).filter((el) =>
      el.className.includes("minmax(0,1fr)"),
    );
    expect(grids.length).toBeGreaterThanOrEqual(2);
  });
});
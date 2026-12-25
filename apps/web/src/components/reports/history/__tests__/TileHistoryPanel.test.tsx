import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { api } from "../../../../lib/api-client";
import { daysAgo } from "../days";
import { TileHistoryPanel } from "../TileHistoryPanel";
import { OFF, ON, serve, show } from "./harness";

vi.mock("../../../../lib/api-client", async (original) => ({
  ...(await original<typeof import("../../../../lib/api-client")>()),
  api: { get: vi.fn() },
}));

const HISTORY = {
  title: "Overdue", keptForYears: 2,
  points: [
    { day: "2026-05-01", status: "ok", value: 0 },
    { day: "2026-05-02", status: "hidden" },
    { day: "2026-05-04", status: "error" },
    { day: "2026-05-05", status: "ok", value: 1234 },
  ],
  marks: [{ day: "2026-05-04", kind: "settings" }, { day: "2026-05-05", kind: "access" }],
};
const open = (history: unknown, schedule: unknown = ON) => {
  serve({ "/reports/r1/history/w1": history, "/reports/r1/schedule": schedule });
  show(<TileHistoryPanel reportId="r1" widgetId="w1" title="Overdue" onClose={() => {}} />);
};

// jsdom has none, and the chart asks for its size.
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("TileHistoryPanel", () => {
  it("has every value in a table, a real zero as 0, and words for days without one", async () => {
    open(HISTORY);
    const table = await screen.findByRole("table", { hidden: true });
    const cells = within(table).getAllByRole("row", { hidden: true }).slice(1).map((row) => within(row).getAllByRole("cell", { hidden: true })[1]!.textContent);
    expect(cells).toEqual([(1234).toLocaleString(), "Not calculated", "Hidden", "0"]);
  });

  it("explains marks and hidden days in words", async () => {
    open(HISTORY);
    expect(await screen.findByText(/it measures something else/)).toBeInTheDocument();
    expect(screen.getByText(/access of another person is used/)).toBeInTheDocument();
    expect(screen.getByText(/1 day is hidden/)).toBeInTheDocument();
  });

  it("asks for the chosen period", async () => {
    open(HISTORY);
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(`/reports/r1/history/w1?from=${daysAgo(30)}`));
    fireEvent.click(screen.getByRole("button", { name: "Everything" }));
    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/reports/r1/history/w1"));
    expect(screen.getByRole("button", { name: "Everything" })).toHaveAttribute("aria-pressed", "true");
  });

  it("without values says when the first ones come, or how to start", async () => {
    open(new Error("x"));
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    cleanup();
    open({ ...HISTORY, points: [], marks: [] });
    expect(await screen.findByText(/The next figures are saved on/)).toBeInTheDocument();
    cleanup();
    open({ ...HISTORY, points: [], marks: [] }, { ...ON, nextAt: "2020-01-01T00:00:00.000Z" });
    expect(await screen.findByText(/in a few minutes/)).toBeInTheDocument();
    cleanup();
    open({ ...HISTORY, points: [], marks: [] }, OFF);
    expect(await screen.findByText(/can start it with “Save history”/)).toBeInTheDocument();
  });
});

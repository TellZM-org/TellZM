import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { api, ApiError } from "../../../../lib/api-client";
import { useReportEditorStore } from "../../../../stores/report-editor.store";
import { ReportCanvas } from "../../ReportCanvas";
import { PastDays } from "../PastDays";
import { PastDayView } from "../PastDayView";
import { formatDay } from "../days";
import { serve, show } from "./harness";

vi.mock("../../../../lib/api-client", async (original) => ({
  ...(await original<typeof import("../../../../lib/api-client")>()),
  api: { get: vi.fn() },
}));

const tile = (widgetId: string, more: object) => ({
  widgetId, title: `T-${widgetId}`, widgetType: "NUMBER_TILE", layout: { x: 0, y: 0, w: 3, h: 2 }, removed: false, status: "ok", ...more,
});
const DAY = {
  day: "2026-05-04", savedAt: "2026-05-04T00:01:00.000Z", timeZone: "UTC",
  tiles: [
    tile("a", { data: { value: 42, label: "Open tasks" } }),
    tile("b", { status: "hidden" }),
    tile("c", { status: "not_saved", widgetType: "DATA_TABLE" }),
    tile("d", { status: "error" }),
    tile("e", { widgetType: "GOAL_TRACKER", data: { value: 40, label: "Done" }, goal: 80, removed: true }),
  ],
};
const past = () => show(<PastDayView reportId="r1" day="2026-05-04" todayHref="/ws/reports/r1" />);

beforeEach(() => {
  vi.clearAllMocks();
  window.matchMedia ??= vi.fn().mockReturnValue({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
});
afterEach(cleanup);

describe("PastDayView", () => {
  it("is clearly a past day, shows saved figures, explains missing ones and marks removed tiles", async () => {
    serve({ "/reports/r1/snapshots/2026-05-04": DAY });
    past();
    expect(await screen.findByText("42")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(`saved on ${formatDay("2026-05-04")}`);
    expect(screen.getByRole("link", { name: "Back to today" })).toHaveAttribute("href", "/ws/reports/r1");
    expect(screen.getByText(/includes a project you do not have access to/)).toBeInTheDocument();
    expect(screen.getByText(/have no history/)).toBeInTheDocument();
    expect(screen.getByText(/could not be calculated on this day/)).toBeInTheDocument();
    expect(await screen.findByText("50%")).toBeInTheDocument();
    expect(screen.getAllByText("No longer in the report")).toHaveLength(1);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("does not touch the store of the live report", async () => {
    serve({ "/reports/r1/snapshots/2026-05-04": DAY });
    const before = useReportEditorStore.getState();
    past();
    fireEvent.click(await screen.findByText("T-b"));
    expect(useReportEditorStore.getState()).toBe(before);
  });

  it.each([404, 400])("says that nothing was saved on an unknown day (%i)", async (status) => {
    serve({ "/reports/r1/snapshots/2026-05-04": new ApiError("X", "x", status) });
    past();
    expect(await screen.findByRole("alert")).toHaveTextContent("Nothing was saved on this day.");
  });
});

describe("PastDays", () => {
  it("lists the days as links and asks for older ones from the last day on", async () => {
    const page = Array.from({ length: 30 }, (_, i) => ({ day: `2026-05-${String(30 - i).padStart(2, "0")}`, savedAt: "" }));
    serve({ "/reports/r1/snapshots?limit=30": page, "/reports/r1/snapshots?limit=30&before=2026-05-01": [{ day: "2026-04-30", savedAt: "" }] });
    show(<PastDays reportId="r1" hrefOf={(day) => `/x?day=${day}`} onClose={() => {}} />);
    expect(await screen.findByRole("link", { name: formatDay("2026-05-30") })).toHaveAttribute("href", "/x?day=2026-05-30");
    fireEvent.click(screen.getByRole("button", { name: "Show older days" }));
    expect(await screen.findByRole("link", { name: formatDay("2026-04-30") })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Show older days" })).toBeNull());
    expect(api.get).toHaveBeenCalledTimes(2);
  });
});

describe("a live report", () => {
  it.each([["projects", true], ["processes", true], ["data_tables", false]])("with figures of %s says whose projects count: %s", (sourceKind, said) => {
    useReportEditorStore.getState().hydrateFromReport({
      id: "r1", name: "R",
      widgets: [{ id: "n", title: "T", widgetType: "NUMBER_TILE", config: { sourceKind, metric: "tasks_created" }, gridX: 0, gridY: 0, gridW: 3, gridH: 2 }],
    });
    show(<ReportCanvas editable={false} widgetData={new Map()} isDataLoading={false} onConfigureWidget={() => {}} />);
    expect(screen.queryAllByText("Counts the projects you can open.")).toHaveLength(said ? 1 : 0);
  });
});

describe("History on the tiles of the live report", () => {
  const widget = (id: string, widgetType: string) => ({ id, title: `T-${id}`, widgetType, config: { metric: "tasks_created" }, gridX: 0, gridY: 0, gridW: 3, gridH: 2 });
  beforeEach(() => {
    useReportEditorStore.getState().hydrateFromReport({ id: "r1", name: "R", widgets: [widget("n", "NUMBER_TILE"), widget("bars", "BAR_CHART")] });
  });

  it("is offered on tiles with one number only, and not in the editor", () => {
    const onShowHistory = vi.fn();
    const canvas = { widgetData: new Map(), isDataLoading: false, onConfigureWidget: () => {} };
    show(<ReportCanvas {...canvas} editable={false} onShowHistory={onShowHistory} />);
    expect(screen.queryByRole("button", { name: "History of T-bars" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "History of T-n" }));
    expect(onShowHistory).toHaveBeenCalledWith({ id: "n", title: "T-n" });
    cleanup();
    show(<ReportCanvas {...canvas} editable />);
    expect(screen.queryByRole("button", { name: /^History of/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Configure" })).toHaveLength(2);
  });
});

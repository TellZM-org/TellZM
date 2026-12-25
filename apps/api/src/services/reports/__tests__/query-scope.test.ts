import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WidgetConfig } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { executeReportQueries, executeSnapshotQueries } from "../query-engine.js";
import { projectTile, reportWorld, type ReportWorld } from "../snapshots/__tests__/world.js";

// Which projects a saved figure includes (spec 084, FR-003).

let w: ReportWorld;
beforeEach(async () => {
  w = await reportWorld();
});

const run = (tiles: Record<string, object>) =>
  executeSnapshotQueries(
    prisma, w.workspace.id, w.owner.id,
    Object.entries(tiles).map(([widgetId, config]) => ({ widgetId, config: config as WidgetConfig })),
  );

describe("the projects of a figure", () => {
  it("are all visible ones, or the chosen ones, also with a count of zero", async () => {
    const { projects, response } = await run({
      all: projectTile("tasks_created"),
      one: projectTile("tasks_created", [w.open.id]),
      zero: projectTile("tasks_completed", [w.closed.id]),
      foreign: projectTile("tasks_created", ["not-a-project"]),
    });
    expect(projects.get("all")).toEqual([w.open.id, w.closed.id].sort());
    expect(projects.get("one")).toEqual([w.open.id]);
    expect(projects.get("zero")).toEqual([w.closed.id]);
    expect(projects.get("foreign")).toEqual([]);
    expect(response.widgets.find((r) => r.widgetId === "all")?.data).toMatchObject({ value: 43 });
  });

  it("are those of both sources, and those of every tile in a formula", async () => {
    const { projects } = await run({
      a: projectTile("tasks_created", [w.open.id]),
      b: projectTile("tasks_created", [w.closed.id]),
      sum: { ...projectTile("calculated"), formula: "$a + $b" },
      half: { ...projectTile("calculated"), formula: "$a / 2" },
      two: {
        ...projectTile("tasks_trend"),
        crossSourceConfigs: [
          { sourceKind: "projects", metric: "tasks_trend", sourceIds: [w.open.id] },
          { sourceKind: "projects", metric: "completed_trend", sourceIds: [w.closed.id] },
        ],
      },
    });
    const both = [w.open.id, w.closed.id].sort();
    expect(projects.get("sum")).toEqual(both);
    expect(projects.get("half")).toEqual([w.open.id]);
    expect(projects.get("two")).toEqual(both);
  });

  it("are not recorded for another source", async () => {
    const { projects } = await run({ routines: { sourceKind: "routines", metric: "runs_completed", timeRange: {} } });
    expect(projects.has("routines")).toBe(false);
  });
});

it("a snapshot leaves out the small trend line and keeps the comparison; the live report is as before", async () => {
  const config = projectTile("tasks_created") as WidgetConfig;
  const count = vi.spyOn(prisma.task, "count");
  const live = (await executeReportQueries(prisma, w.workspace.id, w.owner.id, [{ widgetId: "n", config }])).widgets[0]!.data as { sparkline: number[] };
  const liveQueries = count.mock.calls.length;
  count.mockClear();
  const { response } = await run({ n: config });
  expect(live.sparkline).toHaveLength(30);
  expect(response.widgets[0]!.data).toEqual({ ...live, sparkline: [] });
  expect(liveQueries).toBe(32);
  expect(count.mock.calls.length).toBe(2);
  count.mockRestore();
});

it("names the person behind a label", async () => {
  const { response } = await run({ who: projectTile("tasks_by_assignee"), sla: projectTile("sla_by_assignee") });
  expect(response.widgets[0]!.data).toEqual({
    series: [{ label: "Olga Owner", value: 40, userId: w.owner.id }, { label: "Pat Partial", value: 3, userId: w.partial.id }],
  });
});

/**
 * The time range of a report widget on values collected in routines: the
 * engine used to apply it to counts of runs only, and drew every run ever.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { WidgetConfig } from "@axon/shared-types";
import { prisma, resetDb } from "../../../__tests__/setup.js";
import { queryRoutineMetric } from "../data-sources/routines.source.js";

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);
let ws: { id: string };
let userId: string;

/** A finished run of two steps; the second one carries the collected date. */
async function finishedRun(routineId: string, steps: [string, string], at: Date, value: number, entered?: Date) {
  await prisma.routineRun.create({
    data: {
      routineId,
      status: "COMPLETED",
      scheduledAt: at,
      createdAt: at,
      completedAt: at,
      runTasks: {
        create: [
          { routineTaskId: steps[0], isCompleted: true, completedAt: at, completionData: { Load: value, result: value } },
          { routineTaskId: steps[1], isCompleted: true, completedAt: at, completionData: entered ? { Day: entered.toISOString() } : {} },
        ],
      },
    },
  });
}

beforeEach(async () => {
  await resetDb();
  const user = await prisma.user.create({ data: { clerkId: "c_range", email: "range@example.com", name: "Range" } });
  userId = user.id;
  const company = await prisma.company.create({ data: { name: "Range", slug: "range" } });
  ws = await prisma.workspace.create({ data: { name: "Range", slug: "range", companyId: company.id } });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId, role: "OWNER", isActive: true } });
  const routine = await prisma.routine.create({
    data: {
      workspaceId: ws.id,
      creatorId: user.id,
      startDate: daysAgo(200),
      name: "Load",
      frequency: "DAILY",
      tasks: { create: [{ title: "Load", taskType: "DATA_COLLECTION", sortOrder: 0 }, { title: "Day", taskType: "DATA_COLLECTION", sortOrder: 1 }] },
    },
    include: { tasks: { orderBy: { sortOrder: "asc" } } },
  });
  const steps: [string, string] = [routine.tasks[0]!.id, routine.tasks[1]!.id];
  await finishedRun(routine.id, steps, daysAgo(200), 1);
  await finishedRun(routine.id, steps, daysAgo(40), 2);
  await finishedRun(routine.id, steps, daysAgo(5), 3);
  // Finished yesterday, about a day long ago.
  await finishedRun(routine.id, steps, daysAgo(1), 4, daysAgo(100));
});

type Answer = { series?: Array<{ data: Array<{ y: number }> }>; totals?: Record<string, number> };
const ask = async (config: Partial<WidgetConfig>) =>
  (await queryRoutineMetric(prisma, ws.id, userId, { sourceKind: "routines", metric: "field:Load", timeRange: { preset: "30d" }, ...config })) as Answer;
const values = (a: Answer) => a.series![0]!.data.map((d) => d.y).sort();
const pivot = { metric: "pivot", pivotColumns: [{ field: "Load", aggregation: "sum" as const }] };

describe("time range of collected values", () => {
  it.each([
    ["30d", [3, 4]],
    ["90d", [2, 3, 4]],
    ["all", [1, 2, 3, 4]],
  ] as const)("%s: a field, a calculation and a pivot table show the same runs", async (preset, expected) => {
    const timeRange = { preset };
    expect(values(await ask({ timeRange }))).toEqual(expected);
    expect(values(await ask({ timeRange, metric: "calculation_trend" }))).toEqual(expected);
    const total = expected.reduce((a: number, b) => a + b, 0);
    expect((await ask({ timeRange, ...pivot, pivotGroupBy: [{ dimension: "run_date", granularity: "month" }] })).totals).toEqual({ Load: total });
  });

  it("from and to leave out later runs too", async () => {
    const timeRange = { from: daysAgo(50).toISOString(), to: daysAgo(3).toISOString() };
    expect(values(await ask({ timeRange }))).toEqual([2, 3]);
  });

  it("a widget on a collected date goes by that date, and by the finish where none was entered", async () => {
    const pivotGroupBy = [{ dimension: "field_date:Day", granularity: "day" as const }];
    expect(values(await ask({ pivotGroupBy }))).toEqual([3]);
    expect(values(await ask({ pivotGroupBy, timeRange: { preset: "365d" } }))).toEqual([1, 2, 3, 4]);
    expect((await ask({ ...pivot, pivotGroupBy })).totals).toEqual({ Load: 3 });
  });
});

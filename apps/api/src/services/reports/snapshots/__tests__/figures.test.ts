import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../../../__tests__/setup.js";
import { getDay, getTileHistory } from "../read.service.js";
import { saveSnapshot } from "../save.service.js";
import { projectTile, reportWorld, restrictMembers, tile, type ReportWorld } from "./world.js";

// Figures of the other sources: which projects they belong to, and which labels are never saved.

const DAY = "2026-05-04";
let w: ReportWorld;
beforeEach(async () => {
  w = await reportWorld();
  await restrictMembers(w.workspace.id);
});

const save = (day = DAY) =>
  saveSnapshot(prisma, { reportId: w.report.id, workspaceId: w.workspace.id, day, timeZone: "UTC", runAsUserId: w.owner.id, replace: true });
const shown = async (viewerId: string) => {
  const result = await getDay(prisma, w.report.id, DAY, viewerId);
  if ("error" in result) throw new Error(result.error);
  return Object.fromEntries(result.data.tiles.map((t) => [t.title, t.status]));
};

async function processIn(projectId: string) {
  const team = await prisma.team.create({ data: { workspaceId: w.workspace.id, name: `Team ${projectId}` } });
  return prisma.processTemplate.create({
    data: { workspaceId: w.workspace.id, projectId, ownerTeamId: team.id, responsibleUserId: w.owner.id },
  });
}

describe("figures of processes", () => {
  it.each(["error_rate_trend", "sla_compliance", "top_failure_categories", "queue_depth", "instances_completed", "rework_rate"])(
    "%s is hidden from people who cannot open the project of the process or of one of its runs", async (metric) => {
      const inOpen = await processIn(w.open.id);
      const inClosed = await processIn(w.closed.id);
      const add = (title: string, sourceIds: string[]) => tile(w.report.id, "NUMBER_TILE", { sourceKind: "processes", metric, sourceIds, timeRange: { preset: "30d" } }, { title });
      await add("open", [inOpen.id]);
      await add("closed", [inClosed.id]);
      await add("none", ["unknown"]);
      await save();
      expect(await shown(w.owner.id)).toEqual({ open: "ok", closed: "ok", none: "ok" });
      expect(await shown(w.partial.id)).toEqual({ open: "ok", closed: "hidden", none: "ok" });

      await prisma.project.update({ where: { id: w.closed.id }, data: { processTemplateId: inOpen.id } });
      await save();
      expect(await shown(w.partial.id)).toMatchObject({ open: "hidden" });
    });

  it("an error on a task that moved to a closed project hides the figure", async () => {
    const inOpen = await processIn(w.open.id);
    const task = await prisma.task.findFirstOrThrow({ where: { projectId: w.closed.id } });
    await prisma.processErrorLog.create({
      data: { workspaceId: w.workspace.id, processTemplateId: inOpen.id, taskId: task.id, reasonCategory: "MISSING_STEP", reportedById: w.owner.id },
    });
    const config = { sourceKind: "processes", metric: "top_failure_categories", sourceIds: [inOpen.id], timeRange: { preset: "30d" } };
    await tile(w.report.id, "BAR_CHART", config, { title: "errors" });
    await save();
    expect(await shown(w.owner.id)).toEqual({ errors: "ok" });
    expect(await shown(w.partial.id)).toEqual({ errors: "hidden" });
  });
});

it("a failed formula over a hidden figure is hidden too: a division by zero would tell that it is zero", async () => {
  const zero = await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_completed", [w.closed.id]), { title: "zero" });
  const open = await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created", [w.open.id]), { title: "open" });
  const ratio = await tile(w.report.id, "CALCULATED", { ...projectTile("calculated"), formula: `$${open.id} / $${zero.id}` }, { title: "ratio" });
  await save();
  expect(await shown(w.owner.id)).toMatchObject({ ratio: "error" });
  expect(await shown(w.partial.id)).toMatchObject({ ratio: "hidden" });
  expect(await getTileHistory(prisma, w.report.id, ratio.id, {}, w.partial.id)).toMatchObject({ data: { points: [{ status: "hidden" }] } });
});

it("a formula gets a mark when a tile it refers to measures something else", async () => {
  const a = await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"), { title: "a" });
  const other = await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"), { title: "other" });
  const twice = await tile(w.report.id, "CALCULATED", { ...projectTile("calculated"), formula: `$${a.id} * 2` }, { title: "twice" });
  await save("2026-05-01");
  await prisma.reportWidget.update({ where: { id: other.id }, data: { config: projectTile("tasks_completed") } });
  await save("2026-05-02");
  await prisma.reportWidget.update({ where: { id: a.id }, data: { config: projectTile("tasks_created", [w.open.id]) } });
  await save("2026-05-03");
  expect(await getTileHistory(prisma, w.report.id, twice.id, {}, w.owner.id)).toMatchObject({ data: { marks: [{ day: "2026-05-03", kind: "settings" }] } });
});

describe("labels that people typed", () => {
  const TYPED = "jane.customer@example.test";
  const text = async () => JSON.stringify(await prisma.reportSnapshotTile.findMany());

  async function table() {
    const base = await prisma.baseTable.create({ data: { workspaceId: w.workspace.id, name: "Customers", createdById: w.owner.id } });
    const field = (name: string, type: string, position: number) =>
      prisma.baseField.create({ data: { tableId: base.id, name, type, position, config: { type } } });
    const [email, stage, due] = [await field("Email", "email", 0), await field("Stage", "select", 1), await field("Due", "date", 2)];
    await prisma.baseRecord.createMany({
      data: [0, 1].map((i) => ({ tableId: base.id, createdById: w.owner.id, values: { [email.id]: TYPED, [stage.id]: "won", [due.id]: new Date(Date.now() - i * 86_400_000).toISOString() } })),
    });
    return { base, email, stage, due };
  }

  it("of a data table are not saved; those chosen from a list are", async () => {
    const { base, email, stage } = await table();
    const by = (title: string, fieldId: string) => tile(w.report.id, "BAR_CHART", {
      sourceKind: "data_tables", metric: "records_by_field", dataTableId: base.id, dataTableGroupFieldId: fieldId, timeRange: { preset: "30d" },
    }, { title });
    await by("email", email.id);
    await by("stage", stage.id);
    await save();
    expect(await shown(w.owner.id)).toEqual({ email: "not_saved", stage: "ok" });
    expect(await text()).not.toContain(TYPED);
    expect(await text()).toContain("won");
  });

  it("of a custom field are not saved", async () => {
    const task = await prisma.task.findFirstOrThrow({ where: { projectId: w.open.id } });
    const field = (name: string, type: "PERSON" | "NUMBER" | "SELECT") => prisma.customField.create({ data: { projectId: w.open.id, name, type } });
    const values = [[await field("Contact", "PERSON"), TYPED], [await field("Stage", "SELECT"), "won"], [await field("Hours", "NUMBER"), 5]] as const;
    for (const [f, value] of values) await prisma.customFieldValue.create({ data: { taskId: task.id, customFieldId: f.id, value } });
    for (const groupByCustomField of ["Contact", "Stage"]) {
      await tile(w.report.id, "BAR_CHART", { ...projectTile("custom_field_by_group"), customFieldName: "Hours", groupByCustomField }, { title: groupByCustomField });
    }
    await save();
    expect(await shown(w.owner.id)).toEqual({ Contact: "not_saved", Stage: "ok" });
    expect(await text()).not.toContain(TYPED);
  });

  it("of a collected field are not saved, nor those of a field nobody knows", async () => {
    const routine = await prisma.routine.create({ data: { workspaceId: w.workspace.id, name: "R", creatorId: w.owner.id, frequency: "DAILY", startDate: new Date() } });
    const step = await prisma.routineTask.create({
      data: { routineId: routine.id, title: "S", sortOrder: 0, taskType: "DATA_COLLECTION", config: { fields: [{ name: "Customer", type: "text" }, { name: "Shift", type: "select" }] } },
    });
    const now = new Date();
    const run = await prisma.routineRun.create({ data: { routineId: routine.id, status: "COMPLETED", scheduledAt: now, completedAt: now } });
    await prisma.routineRunTask.create({
      data: { runId: run.id, routineTaskId: step.id, completedAt: now, completedById: w.owner.id, completionData: { Customer: TYPED, Shift: "early", Old: TYPED } },
    });
    for (const dimension of ["Customer", "Shift", "Old", "field_date:Customer", "run_date"]) {
      await tile(w.report.id, "PIVOT_TABLE", {
        sourceKind: "routines", metric: "pivot", timeRange: {}, pivotColumns: [{ field: "n", aggregation: "count" }], pivotGroupBy: [{ dimension }],
      }, { title: dimension });
    }
    await save();
    expect(await shown(w.owner.id)).toEqual({ Customer: "not_saved", Shift: "ok", Old: "not_saved", "field_date:Customer": "not_saved", run_date: "ok" });
    expect(await text()).not.toContain(TYPED);
  });

  it("a number of a table reads its records once for a snapshot, and leaves the trend line out", async () => {
    const { base, due } = await table();
    await tile(w.report.id, "NUMBER_TILE", { sourceKind: "data_tables", metric: "record_count", dataTableId: base.id, dataTableDateFieldId: due.id, timeRange: { preset: "30d" } });
    const reads = vi.spyOn(prisma.baseRecord, "findMany");
    await save();
    expect(reads).toHaveBeenCalledTimes(1);
    reads.mockRestore();
    expect(await prisma.reportSnapshotTile.findFirstOrThrow()).toMatchObject({ status: "ok", value: 2 });
  });
});

it("saves again when the clean-up removed the list of projects in between", async () => {
  await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"));
  const real = prisma.reportSnapshotScope.findMany.bind(prisma.reportSnapshotScope);
  const spy = vi.spyOn(prisma.reportSnapshotScope, "findMany").mockImplementationOnce((async (args: Parameters<typeof real>[0]) => {
    const rows = await real(args);
    await prisma.reportSnapshotScope.deleteMany();
    return rows;
  }) as never);
  expect(await save()).toBe("saved");
  spy.mockRestore();
  expect((await prisma.reportSnapshotTile.findFirstOrThrow()).scopeId).not.toBeNull();
});

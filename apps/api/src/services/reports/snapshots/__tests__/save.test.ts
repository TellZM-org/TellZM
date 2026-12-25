import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../../__tests__/setup.js";
import { dayToDate } from "../due.js";
import { saveSnapshot, SnapshotFailedError, type SaveSnapshotInput } from "../save.service.js";
import { projectTile, reportWorld, tasks, tile, type ReportWorld } from "./world.js";

let w: ReportWorld;
beforeEach(async () => {
  w = await reportWorld();
});

const save = (more: Partial<SaveSnapshotInput> = {}) =>
  saveSnapshot(prisma, { reportId: w.report.id, workspaceId: w.workspace.id, day: "2026-05-04", timeZone: "Asia/Riyadh", runAsUserId: w.owner.id, replace: false, ...more });
const saved = () => prisma.reportSnapshotTile.findMany({ orderBy: { title: "asc" } });
const BROKEN = { sourceKind: "data_tables", metric: "record_count", dataTableId: "secret-internal-id", timeRange: {} };

describe("saving a report", () => {
  it("keeps values, settings, projects and whose access was used", async () => {
    const n = await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"));
    expect(await save()).toBe("saved");
    const snapshot = await prisma.reportSnapshot.findFirstOrThrow({ include: { tiles: { include: { scope: true } } } });
    expect(snapshot).toMatchObject({ snapshotDate: dayToDate("2026-05-04"), timezone: "Asia/Riyadh", runAsUserId: w.owner.id });
    expect(snapshot.tiles).toHaveLength(1);
    expect(snapshot.tiles[0]).toMatchObject({ widgetId: n.id, status: "ok", value: 43, title: "NUMBER_TILE" });
    expect(snapshot.tiles[0]!.scope?.projectIds).toEqual([w.open.id, w.closed.id].sort());
  });

  it("does not change what was saved when tasks, tiles and the report change (SC-003)", async () => {
    const n = await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"), { title: "a" });
    await tile(w.report.id, "BAR_CHART", projectTile("tasks_by_status"), { title: "b" });
    await save();
    const before = await saved();
    await prisma.task.deleteMany({ where: { projectId: w.open.id } });
    await prisma.reportWidget.delete({ where: { id: n.id } });
    await prisma.reportWidget.updateMany({ data: { title: "renamed", config: projectTile("completion_rate") } });
    await prisma.report.update({ where: { id: w.report.id }, data: { name: "Other" } });
    expect(await save()).toBe("exists");
    expect(await saved()).toEqual(before);
  });

  it("stores the list of projects once, however many tiles and days use it", async () => {
    await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"));
    await tile(w.report.id, "BAR_CHART", projectTile("tasks_by_status"));
    await save();
    await save({ day: "2026-05-05" });
    expect(await prisma.reportSnapshotTile.count()).toBe(4);
    expect(await prisma.reportSnapshotScope.count()).toBe(1);
  });

  it("writes no name and no email address", async () => {
    await tile(w.report.id, "BAR_CHART", projectTile("tasks_by_assignee"));
    await prisma.user.update({ where: { id: w.partial.id }, data: { name: null } });
    await save();
    const text = JSON.stringify(await saved());
    expect(text).toContain(w.partial.id);
    expect(text).not.toMatch(/Olga|@example\.test/);
  });

  it("saves the other tiles when one fails, without the reason", async () => {
    await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"), { title: "a" });
    await tile(w.report.id, "NUMBER_TILE", BROKEN, { title: "b" });
    await save();
    const [good, bad] = await saved();
    expect(good).toMatchObject({ status: "ok", value: 43 });
    expect(bad).toMatchObject({ status: "error", value: null, data: null });
  });

  it("saves nothing and fails when every tile fails", async () => {
    await tile(w.report.id, "NUMBER_TILE", BROKEN);
    await expect(save()).rejects.toBeInstanceOf(SnapshotFailedError);
    expect(await prisma.reportSnapshot.count()).toBe(0);
  });

  it("saves nothing for a report without tiles", async () => {
    expect(await save()).toBe("no_tiles");
    expect(await prisma.reportSnapshot.count()).toBe(0);
  });

  it("marks a list of records as not saved", async () => {
    await tile(w.report.id, "DATA_TABLE", { ...BROKEN, metric: "records_table" });
    expect(await save()).toBe("saved");
    expect((await saved())[0]).toMatchObject({ status: "not_saved", data: null });
  });
});

describe("one snapshot a day (FR-009)", () => {
  it("holds when several processes save at the same moment", async () => {
    await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"));
    const outcomes = await Promise.all([save(), save(), save(), save()]);
    expect(outcomes.filter((o) => o === "saved")).toHaveLength(1);
    expect(await prisma.reportSnapshot.count()).toBe(1);
    expect(await prisma.reportSnapshotTile.count()).toBe(1);
  });

  it("a save by hand replaces the figures of the day", async () => {
    await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"));
    await save();
    await tasks(w.workspace.id, w.open.id, w.owner.id, 1);
    expect(await save({ replace: true })).toBe("saved");
    expect(await saved()).toMatchObject([{ value: 44 }]);
    expect(await prisma.reportSnapshot.count()).toBe(1);
  });

  it("a row of the old kind, without tiles, does not stand in the way", async () => {
    await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"));
    await prisma.reportSnapshot.create({ data: { reportId: w.report.id, snapshotDate: dayToDate("2026-05-04"), widgetValues: { a: 1 } } });
    expect(await save()).toBe("saved");
    expect(await prisma.reportSnapshot.count()).toBe(1);
  });
});

it("deleting a workspace for good removes everything that was saved", async () => {
  await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"));
  await save();
  await prisma.workspace.delete({ where: { id: w.workspace.id } });
  expect(await prisma.reportSnapshot.count() + (await prisma.reportSnapshotTile.count()) + (await prisma.reportSnapshotScope.count())).toBe(0);
});

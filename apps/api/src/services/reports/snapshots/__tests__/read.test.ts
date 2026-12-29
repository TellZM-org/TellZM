import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../../__tests__/setup.js";
import { getDay, getTileHistory, listDays } from "../read.service.js";
import { saveSnapshot } from "../save.service.js";
import { grantProject, projectTile, reportWorld, restrictMembers, tile, type ReportWorld } from "./world.js";

const DAY = "2026-05-04";
let w: ReportWorld;
beforeEach(async () => {
  w = await reportWorld();
  await restrictMembers(w.workspace.id);
});

const save = (day = DAY, runAsUserId = w.owner.id) =>
  saveSnapshot(prisma, { reportId: w.report.id, workspaceId: w.workspace.id, day, timeZone: "UTC", runAsUserId, replace: true });
const statuses = async (viewerId: string, day = DAY) => {
  const result = await getDay(prisma, w.report.id, day, viewerId);
  if ("error" in result) return result.error;
  return Object.fromEntries(result.data.tiles.map((t) => [t.title, t.status]));
};

async function mixedReport() {
  const add = (title: string, kind: string, config: object) => tile(w.report.id, kind, config, { title });
  const open = await add("open", "NUMBER_TILE", projectTile("tasks_created", [w.open.id]));
  const closed = await add("closed", "NUMBER_TILE", projectTile("tasks_created", [w.closed.id]));
  await add("zero in closed", "NUMBER_TILE", projectTile("tasks_completed", [w.closed.id]));
  await add("all", "BAR_CHART", projectTile("tasks_by_project"));
  await add("formula", "CALCULATED", { ...projectTile("calculated"), formula: `$${open.id} + $${closed.id}` });
  await add("open formula", "CALCULATED", { ...projectTile("calculated"), formula: `$${open.id} * 2` });
  await add("two sources", "LINE_CHART", {
    sourceKind: "routines", metric: "runs_trend", timeRange: {},
    crossSourceConfigs: [{ sourceKind: "routines", metric: "runs_trend" }, { sourceKind: "projects", metric: "tasks_trend", sourceIds: [w.closed.id] }],
  });
  await add("routines", "NUMBER_TILE", { sourceKind: "routines", metric: "runs_completed", timeRange: {} });
  await save();
  return { open, closed };
}
const HIDDEN_FOR_PARTIAL = {
  open: "ok", "open formula": "ok", routines: "ok",
  closed: "hidden", "zero in closed": "hidden", all: "hidden", formula: "hidden", "two sources": "hidden",
};

describe("who sees which saved figure (FR-001)", () => {
  it("everything for a person who sees all projects, only their own for the others", async () => {
    await mixedReport();
    expect(new Set(Object.values(await statuses(w.owner.id) as object))).toEqual(new Set(["ok"]));
    expect(await statuses(w.partial.id)).toEqual(HIDDEN_FOR_PARTIAL);
    expect(await statuses(w.none.id)).toEqual({ ...HIDDEN_FOR_PARTIAL, open: "hidden", "open formula": "hidden" });
  });

  it("a hidden figure carries no value, no setting and no project", async () => {
    const { closed } = await mixedReport();
    const day = JSON.stringify(await getDay(prisma, w.report.id, DAY, w.partial.id));
    const history = JSON.stringify(await getTileHistory(prisma, w.report.id, closed.id, {}, w.partial.id));
    for (const text of [day, history]) {
      expect(text).not.toContain(w.closed.id);
      expect(text).not.toContain("Closed project");
      // Without the time of saving: its minutes, seconds or milliseconds can be 40 or 43.
      expect(text.replace(/"savedAt":"[^"]*"/g, "")).not.toMatch(/\b(40|43)\b/);
    }
    expect(JSON.parse(history).data.points).toEqual([{ day: DAY, status: "hidden" }]);
  });

  it("follows the access of the moment, also for old days", async () => {
    await mixedReport();
    const grant = await grantProject(w.workspace.id, w.partial.id, w.closed.id);
    expect(new Set(Object.values(await statuses(w.partial.id) as object))).toEqual(new Set(["ok"]));
    await prisma.permission.delete({ where: { id: grant.id } });
    expect(await statuses(w.partial.id)).toEqual(HIDDEN_FOR_PARTIAL);
  });

  it("a figure of routines or processes is hidden without the right to view them, also inside a formula (spec 088)", async () => {
    await prisma.routine.create({ data: { workspaceId: w.workspace.id, creatorId: w.owner.id, name: "Load", frequency: "DAILY", startDate: new Date() } });
    const add = (title: string, config: object) => tile(w.report.id, "NUMBER_TILE", config, { title });
    const routines = await add("routines", { sourceKind: "routines", metric: "runs_completed", timeRange: {} });
    await add("processes", { sourceKind: "processes", metric: "queue_depth", timeRange: {} });
    await tile(w.report.id, "CALCULATED", { ...projectTile("calculated"), formula: `$${routines.id} + 1` }, { title: "formula" });
    await save();
    const role = await prisma.workspaceRole.findFirstOrThrow({ where: { workspaceId: w.workspace.id, name: "Member" } });
    const withRights = async (rights: Prisma.JsonObject) => {
      await prisma.workspaceRole.update({ where: { id: role.id }, data: { capabilities: { ...(role.capabilities as Prisma.JsonObject), view_projects: "workspace", ...rights } } });
      return statuses(w.partial.id);
    };
    expect(await withRights({})).toEqual({ routines: "ok", processes: "ok", formula: "ok" });
    expect(await withRights({ view_routines: "none" })).toEqual({ routines: "hidden", processes: "ok", formula: "hidden" });
    expect(await withRights({ view_processes: "none" })).toEqual({ routines: "ok", processes: "hidden", formula: "ok" });
  });

  it("a figure with a deleted project stays visible only to people who see all projects", async () => {
    await mixedReport();
    await prisma.project.update({ where: { id: w.open.id }, data: { deletedAt: new Date() } });
    expect(await statuses(w.owner.id)).toMatchObject({ open: "ok" });
    expect(await statuses(w.partial.id)).toMatchObject({ open: "hidden", routines: "ok" });
  });

  it("a project figure without its list of projects is hidden", async () => {
    await mixedReport();
    await prisma.reportSnapshotTile.updateMany({ data: { scopeId: null } });
    expect(await statuses(w.partial.id)).toMatchObject({ open: "hidden", "two sources": "hidden", routines: "ok" });
  });

  it("a person who left sees no project figure", async () => {
    await mixedReport();
    await prisma.workspaceMember.updateMany({ where: { userId: w.partial.id }, data: { isActive: false } });
    expect(await statuses(w.partial.id)).toMatchObject({ open: "hidden" });
  });
});

describe("a past day", () => {
  it("shows the tiles as they were, marks removed ones and says nothing about an unknown day", async () => {
    const goal = await tile(w.report.id, "GOAL_TRACKER", { ...projectTile("tasks_created"), targetValue: 50 }, { title: "goal" });
    await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"), { title: "kept", sortOrder: 4 });
    await save();
    await prisma.reportWidget.delete({ where: { id: goal.id } });
    const result = await getDay(prisma, w.report.id, DAY, w.owner.id);
    expect(result).toMatchObject({
      data: { day: DAY, timeZone: "UTC", tiles: [{ title: "goal", removed: true, goal: 50, data: { value: 43 } }, { title: "kept", removed: false, layout: { y: 4 } }] },
    });
    expect(await statuses(w.owner.id, "2026-05-05")).toBe("NOT_FOUND");
  });

  it("shows the present name, and none after the account was closed", async () => {
    await tile(w.report.id, "BAR_CHART", projectTile("tasks_by_assignee"), { title: "who" });
    await save();
    const labels = async () => {
      const result = await getDay(prisma, w.report.id, DAY, w.owner.id);
      if ("error" in result) throw new Error(result.error);
      return (result.data.tiles[0]!.data as { series: { label: string }[] }).series.map((s) => s.label);
    };
    await prisma.user.update({ where: { id: w.owner.id }, data: { name: "Olga New" } });
    await prisma.user.update({ where: { id: w.partial.id }, data: { name: null, email: "closed-account@example.test", anonymisedAt: new Date() } });
    expect(await labels()).toEqual(["Olga New", "Former member"]);
  });

  it("lists the saved days, newest first, page by page", async () => {
    await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"));
    for (const day of ["2026-05-01", "2026-05-03", "2026-05-02"]) await save(day);
    expect((await listDays(prisma, w.report.id, { limit: 2 })).map((d) => d.day)).toEqual(["2026-05-03", "2026-05-02"]);
    expect((await listDays(prisma, w.report.id, { limit: 2, before: "2026-05-02" })).map((d) => d.day)).toEqual(["2026-05-01"]);
  });
});

describe("the history of a tile", () => {
  it("has the values in order, no point for a missing day, and marks for changes", async () => {
    const n = await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"), { title: "n" });
    const admin = await prisma.workspaceRole.findFirstOrThrow({ where: { workspaceId: w.workspace.id, name: "Admin" } });
    await prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId: w.workspace.id, userId: w.none.id } }, data: { role: "ADMIN", roleId: admin.id } });
    await save("2026-05-01");
    await save("2026-05-03");
    await prisma.reportWidget.update({ where: { id: n.id }, data: { config: projectTile("tasks_created", [w.open.id]) } });
    await save("2026-05-04");
    await save("2026-05-05", w.none.id);
    expect(await getTileHistory(prisma, w.report.id, n.id, {}, w.owner.id)).toEqual({
      data: {
        title: "n", keptForYears: 2,
        points: [["01", 43], ["03", 43], ["04", 3], ["05", 3]].map(([d, value]) => ({ day: `2026-05-${d}`, status: "ok", value })),
        marks: [{ day: "2026-05-04", kind: "settings" }, { day: "2026-05-05", kind: "access" }],
      },
    });
    expect(await getTileHistory(prisma, w.report.id, n.id, { from: "2026-05-03", to: "2026-05-04" }, w.owner.id)).toMatchObject({
      data: { points: [{ day: "2026-05-03" }, { day: "2026-05-04" }] },
    });
  });

  it("belongs to its report: a tile of another one is not found, a removed one is", async () => {
    const n = await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"), { title: "n" });
    await save();
    const other = await prisma.report.create({ data: { workspaceId: w.workspace.id, name: "Other", createdById: w.owner.id } });
    expect(await getTileHistory(prisma, other.id, n.id, {}, w.owner.id)).toMatchObject({ error: "NOT_FOUND" });
    await prisma.reportWidget.delete({ where: { id: n.id } });
    expect(await getTileHistory(prisma, w.report.id, n.id, {}, w.owner.id)).toMatchObject({ data: { points: [{ value: 43 }] } });
  });

  it("asks the same few questions for two years as for one day (SC-005)", async () => {
    const n = await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"), { title: "n" });
    await save("2024-05-01");
    const first = await prisma.reportSnapshotTile.findFirstOrThrow();
    const days = Array.from({ length: 729 }, (_, i) => ({ id: `s${i}`, reportId: w.report.id, snapshotDate: new Date(Date.UTC(2024, 4, 2 + i)) }));
    await prisma.reportSnapshot.createMany({ data: days });
    const { id: _id, data: _data, config, ...copy } = first;
    await prisma.reportSnapshotTile.createMany({ data: days.map((d) => ({ ...copy, config: config as object, snapshotId: d.id })) });
    const spies = [vi.spyOn(prisma.reportSnapshotTile, "findMany"), vi.spyOn(prisma.reportSnapshotScope, "findMany"), vi.spyOn(prisma.project, "findMany")];
    const start = performance.now();
    const result = await getTileHistory(prisma, w.report.id, n.id, {}, w.partial.id);
    expect(performance.now() - start).toBeLessThan(2_000);
    expect(result).toMatchObject({ data: { points: { length: 730 } } });
    expect(spies.map((spy) => spy.mock.calls.length)).toEqual([1, 1, 1]);
    spies.forEach((spy) => spy.mockRestore());
  });
});

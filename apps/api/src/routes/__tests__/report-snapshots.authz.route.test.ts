import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import reportSnapshotsRoute from "../report-snapshots.route.js";
import { projectTile, reportWorld, restrictMembers, tile, user, type ReportWorld } from "../../services/reports/snapshots/__tests__/world.js";
import { buildAuthzApp, expectForbidden, expectRefused, setActingUser, teardownAuthzHarness } from "./authz-harness.js";

// Who may read saved figures and who may start, change and end saving (spec 084, SC-001). The way in for people of
// another workspace is also covered in work.authz.route.test.ts.

let app: FastifyInstance;
let w: ReportWorld;
let closedTile: string;

beforeAll(async () => {
  app = await buildAuthzApp([reportSnapshotsRoute]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});
beforeEach(async () => {
  w = await reportWorld();
  await restrictMembers(w.workspace.id);
  await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created", [w.open.id]), { title: "open" });
  closedTile = (await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created", [w.closed.id]), { title: "closed" })).id;
  await tile(w.report.id, "BAR_CHART", projectTile("tasks_by_project"), { title: "all" });
});

type Call = { method: "GET" | "PUT" | "POST" | "DELETE"; url: string; payload?: object };
const as = (person: { id: string }, call: Call) => {
  setActingUser(person);
  return app.inject(call);
};
const path = (rest: string) => `/reports/${w.report.id}/${rest}`;
const READS = (day: string): Call[] => [
  { method: "GET", url: path("schedule") },
  { method: "GET", url: path("snapshots") },
  { method: "GET", url: path(`snapshots/${day}`) },
  { method: "GET", url: path(`history/${closedTile}`) },
];
const WRITES = (): Call[] => [
  { method: "PUT", url: path("schedule"), payload: { frequency: "daily", timeZone: "UTC" } },
  { method: "POST", url: path("snapshots") },
  { method: "DELETE", url: path("schedule") },
];
async function save(): Promise<string> {
  const res = await as(w.owner, { method: "POST", url: path("snapshots") });
  expect(res.statusCode, res.body).toBe(201);
  return res.json<{ data: { day: string } }>().data.day;
}
async function giveRole(userId: string, capabilities: object) {
  const role = await prisma.workspaceRole.create({ data: { workspaceId: w.workspace.id, name: `R-${userId}`, capabilities } });
  await prisma.workspaceMember.updateMany({ where: { userId, workspaceId: w.workspace.id }, data: { roleId: role.id } });
}

describe("reading saved figures", () => {
  it("shows all to a person who sees all projects", async () => {
    const day = await save();
    const res = await as(w.owner, { method: "GET", url: path(`snapshots/${day}`) });
    expect(res.json<{ data: { tiles: { status: string }[] } }>().data.tiles.map((t) => t.status)).toEqual(["ok", "ok", "ok"]);
    expect(res.body).toContain("Closed project");
  });

  it("no answer tells the others a value, a name or an id of a project they may not see", async () => {
    const day = await save();
    for (const person of [w.partial, w.none]) {
      for (const call of READS(day)) {
        const res = await as(person, call);
        expect(res.statusCode, `${call.url} ${res.body}`).toBe(200);
        expect(res.body).not.toContain("Closed project");
        expect(res.body).not.toContain(w.closed.id);
        expect(res.body).not.toMatch(/"value":(40|43)\b/);
      }
    }
    const res = await as(w.partial, { method: "GET", url: path(`snapshots/${day}`) });
    expect(res.json<{ data: { tiles: { title: string; status: string }[] } }>().data.tiles.map((t) => [t.title, t.status])).toEqual([["open", "ok"], ["closed", "hidden"], ["all", "hidden"]]);
  });

  it("the save of a person with less access answers with the day only and holds only their figures", async () => {
    await giveRole(w.partial.id, { view_reports: true, manage_reports: "workspace" });
    const res = await as(w.partial, { method: "POST", url: path("snapshots") });
    expect(res.json()).toEqual({ success: true, data: { day: expect.any(String) } });
    const saved = await prisma.reportSnapshotTile.findFirstOrThrow({ where: { title: "closed" } });
    // As in the live report: no project, no data. Not the 40 of the project they may not see.
    expect(saved).toMatchObject({ value: null, data: { series: [] } });
  });

  it("refuses an unknown day and a wrong date", async () => {
    expectRefused(await as(w.owner, { method: "GET", url: path("snapshots/2020-01-01") }));
    for (const day of ["today", "2026-13-40"]) {
      await expect(as(w.owner, { method: "GET", url: path(`snapshots/${day}`) }).then((r) => r.statusCode)).resolves.toBe(400);
    }
  });
});

describe("starting, changing and ending", () => {
  it("is refused to people who may only view, and changes nothing", async () => {
    await giveRole(w.partial.id, { view_reports: true, manage_reports: "none" });
    for (const call of WRITES()) expectForbidden(await as(w.partial, call));
    expect(await prisma.reportSchedule.count() + (await prisma.reportSnapshot.count())).toBe(0);
  });

  it("with the right for own reports only reaches own reports, with that for the team those of a teammate", async () => {
    await giveRole(w.partial.id, { view_reports: true, manage_reports: "own" });
    for (const call of WRITES()) expectForbidden(await as(w.partial, call));
    await giveRole(w.none.id, { view_reports: true, manage_reports: "team" });
    for (const call of WRITES()) expectForbidden(await as(w.none, call));
    const team = await prisma.team.create({ data: { workspaceId: w.workspace.id, name: "T" } });
    await prisma.teamMember.createMany({ data: [w.owner, w.none].map((p) => ({ teamId: team.id, userId: p.id })) });
    for (const call of WRITES()) expect((await as(w.none, call)).statusCode, call.url).toBeLessThan(300);
    await prisma.report.update({ where: { id: w.report.id }, data: { createdById: w.partial.id } });
    for (const call of WRITES()) expect((await as(w.partial, call)).statusCode, call.url).toBeLessThan(300);
  });

  it("without the right to view, reading is refused", async () => {
    await giveRole(w.partial.id, { view_reports: false });
    for (const call of READS(await save())) expectForbidden(await as(w.partial, call));
  });

  it("an outsider, and everybody for a deleted report, gets the answer of a missing report", async () => {
    const day = await save();
    const outsider = await user("Out");
    for (const call of [...READS(day), ...WRITES()]) expectRefused(await as(outsider, call));
    await prisma.report.update({ where: { id: w.report.id }, data: { deletedAt: new Date() } });
    for (const call of [...READS(day), ...WRITES()]) expectRefused(await as(w.owner, call));
  });

  it("refuses an unknown time zone and frequency", async () => {
    for (const payload of [{ frequency: "daily", timeZone: "Mars/Base" }, { frequency: "hourly", timeZone: "UTC" }, {}]) {
      expect((await as(w.owner, { method: "PUT", url: path("schedule"), payload })).statusCode).toBe(400);
    }
  });
});

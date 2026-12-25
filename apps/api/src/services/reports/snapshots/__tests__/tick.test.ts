import { beforeEach, describe, expect, it, vi } from "vitest";

const plan = vi.hoisted(() => ({ paused: false }));
vi.mock("../../../../edition/entitlements.js", async (original) => ({
  ...(await original<typeof import("../../../../edition/entitlements.js")>()),
  checkCapabilityRunPause: async () => (plan.paused ? { paused: true, planKey: "FREE", reason: "no", upgradeUrl: "" } : { paused: false }),
  notifyAutomationPausedOnce: async () => undefined,
}));

import { prisma } from "../../../../__tests__/setup.js";
import { reportSnapshotsQueue } from "../../../../lib/queues.js";
import { runReportJob, runSnapshotTick } from "../tick.service.js";
import { projectTile, reportWorld, tile, type ReportWorld } from "./world.js";

const at = (iso: string) => new Date(iso);
const PLANNED = at("2026-05-04T00:00:00Z");
let w: ReportWorld;
beforeEach(async () => {
  plan.paused = false;
  w = await reportWorld();
  await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"));
  await prisma.reportSchedule.create({ data: { reportId: w.report.id, nextRunAt: PLANNED, runAsUserId: w.owner.id } });
  await reportSnapshotsQueue.obliterate({ force: true });
});
const row = () => prisma.reportSchedule.findUniqueOrThrow({ where: { reportId: w.report.id } });
const days = async () => (await prisma.reportSnapshot.findMany({ orderBy: { snapshotDate: "asc" } })).map((s) => s.snapshotDate.toISOString().slice(0, 10));
const notices = () => prisma.notification.count({ where: { type: "report_history_missed" } });

describe("the tick", () => {
  it("gives a due report one job, however often it runs in the hour, and none before its time", async () => {
    expect(await runSnapshotTick(prisma, at("2026-05-03T23:55:00Z"))).toBe(0);
    await runSnapshotTick(prisma, at("2026-05-04T00:05:00Z"));
    await runSnapshotTick(prisma, at("2026-05-04T00:10:00Z"));
    expect(await reportSnapshotsQueue.getJobCountByTypes("waiting", "delayed", "prioritized")).toBe(1);
    await runSnapshotTick(prisma, at("2026-05-04T01:05:00Z"));
    expect(await reportSnapshotsQueue.getJobCountByTypes("waiting", "delayed", "prioritized")).toBe(2);
  });

  it("finds every report when many are due at once", async () => {
    const reports = Array.from({ length: 450 }, (_, i) => ({ id: `many-${i}`, workspaceId: w.workspace.id, name: `R${i}`, createdById: w.owner.id }));
    await prisma.report.createMany({ data: reports });
    await prisma.reportSchedule.createMany({ data: reports.map((r) => ({ reportId: r.id, nextRunAt: PLANNED, runAsUserId: w.owner.id })) });
    expect(await runSnapshotTick(prisma, PLANNED)).toBe(451);
  });

  it("passes over a deleted report without counting its days, and goes on after it is restored", async () => {
    await prisma.report.update({ where: { id: w.report.id }, data: { deletedAt: new Date() } });
    expect(await runSnapshotTick(prisma, at("2026-05-20T10:00:00Z"))).toBe(0);
    expect(await row()).toMatchObject({ missedInRow: 0, nextRunAt: at("2026-05-21T00:00:00Z") });
    await prisma.report.update({ where: { id: w.report.id }, data: { deletedAt: null } });
    expect(await runSnapshotTick(prisma, at("2026-05-21T00:05:00Z"))).toBe(1);
  });

  it("a plan without saving moves on without a missed day, and goes on by itself", async () => {
    plan.paused = true;
    expect(await runSnapshotTick(prisma, at("2026-05-09T10:00:00Z"))).toBe(0);
    expect(await row()).toMatchObject({ enabled: true, missedInRow: 0, nextRunAt: at("2026-05-10T00:00:00Z") });
    plan.paused = false;
    expect(await runSnapshotTick(prisma, at("2026-05-10T00:05:00Z"))).toBe(1);
  });

  it("leaves days that ended as gaps, and tells the manager once after three", async () => {
    expect(await runSnapshotTick(prisma, at("2026-05-06T08:00:00Z"))).toBe(1);
    expect(await row()).toMatchObject({ missedInRow: 2, nextRunAt: at("2026-05-06T00:00:00Z") });
    expect(await notices()).toBe(0);
    await runSnapshotTick(prisma, at("2026-05-07T00:05:00Z"));
    await runSnapshotTick(prisma, at("2026-05-08T00:05:00Z"));
    expect(await row()).toMatchObject({ missedInRow: 4 });
    expect(await notices()).toBe(1);
    await runReportJob(prisma, w.report.id, at("2026-05-08T00:06:00Z"));
    expect(await row()).toMatchObject({ missedInRow: 0, missNoticeAt: null });
    expect(await days()).toEqual(["2026-05-08"]);
    await runSnapshotTick(prisma, at("2026-05-12T00:05:00Z"));
    expect(await notices()).toBe(2);
  });
});

describe("the job of one report", () => {
  it("saves the planned day once and plans the next", async () => {
    await runReportJob(prisma, w.report.id, at("2026-05-04T06:00:00Z"));
    await runReportJob(prisma, w.report.id, at("2026-05-04T06:00:01Z"));
    expect(await days()).toEqual(["2026-05-04"]);
    expect(await row()).toMatchObject({ nextRunAt: at("2026-05-05T00:00:00Z") });
  });

  it("does nothing when the planned day has ended", async () => {
    await runReportJob(prisma, w.report.id, at("2026-05-05T00:00:00Z"));
    // The day of the job is a planned day itself and is saved; the one that ended is not.
    expect(await days()).toEqual(["2026-05-05"]);
  });

  it("weekly: a Monday that ended is not made up on Tuesday", async () => {
    await prisma.reportSchedule.updateMany({ data: { frequency: "weekly" } });
    await runReportJob(prisma, w.report.id, at("2026-05-05T09:00:00Z"));
    expect(await days()).toEqual([]);
  });

  it("does not undo a change of the schedule that was made while it saved", async () => {
    const real = prisma.reportWidget.findMany.bind(prisma.reportWidget);
    const spy = vi.spyOn(prisma.reportWidget, "findMany").mockImplementationOnce((async (args: Parameters<typeof real>[0]) => {
      await prisma.reportSchedule.updateMany({ data: { frequency: "weekly" } });
      return real(args);
    }) as never);
    await runReportJob(prisma, w.report.id, at("2026-05-04T00:05:00Z"));
    spy.mockRestore();
    expect(await days()).toEqual(["2026-05-04"]);
    expect((await row()).nextRunAt).toEqual(PLANNED);
    // The next look finds the day saved and plans by the new settings.
    await runReportJob(prisma, w.report.id, at("2026-05-04T00:10:00Z"));
    expect(await row()).toMatchObject({ frequency: "weekly", nextRunAt: at("2026-05-11T00:00:00Z") });
    expect(await days()).toEqual(["2026-05-04"]);
  });

  it("does not save a day twice after the time zone was changed", async () => {
    await runReportJob(prisma, w.report.id, at("2026-05-04T06:00:00Z"));
    await prisma.reportSchedule.updateMany({ data: { timezone: "America/New_York", nextRunAt: at("2026-05-04T06:01:00Z") } });
    await runReportJob(prisma, w.report.id, at("2026-05-04T06:01:00Z"));
    expect(await days()).toEqual(["2026-05-04"]);
    expect(await row()).toMatchObject({ nextRunAt: at("2026-05-05T04:00:00Z") });
  });

  it.each([
    ["left the workspace", "person_left", () => prisma.workspaceMember.updateMany({ where: { userId: w.owner.id }, data: { isActive: false } })],
    ["closed the account", "person_left", () => prisma.user.update({ where: { id: w.owner.id }, data: { anonymisedAt: new Date() } })],
    ["may no longer manage the report", "no_right", async () => {
      await prisma.report.updateMany({ data: { createdById: w.partial.id } });
      const role = await prisma.workspaceRole.create({ data: { workspaceId: w.workspace.id, name: "Reader", capabilities: { view_reports: "workspace", manage_reports: "own" } } });
      await prisma.workspaceMember.updateMany({ where: { userId: w.owner.id }, data: { role: "MEMBER", roleId: role.id } });
    }],
  ] as const)("pauses with the reason when the person %s", async (_what, reason, change) => {
    await change();
    await runReportJob(prisma, w.report.id, at("2026-05-04T00:05:00Z"));
    expect(await row()).toMatchObject({ enabled: false, pausedReason: reason });
    expect(await days()).toEqual([]);
    expect(await runSnapshotTick(prisma, at("2026-05-05T00:05:00Z"))).toBe(0);
  });

  it("a report without tiles is not a missed day", async () => {
    await prisma.reportWidget.deleteMany();
    await runReportJob(prisma, w.report.id, at("2026-05-04T00:05:00Z"));
    expect(await row()).toMatchObject({ missedInRow: 0, nextRunAt: at("2026-05-05T00:00:00Z") });
    expect(await days()).toEqual([]);
  });

  it("fails, so that the queue tries again, when no tile can be calculated", async () => {
    await prisma.reportWidget.updateMany({ data: { config: { sourceKind: "data_tables", metric: "record_count", timeRange: {} } } });
    await expect(runReportJob(prisma, w.report.id, at("2026-05-04T00:05:00Z"))).rejects.toThrow("No tile");
    expect(await row()).toMatchObject({ nextRunAt: PLANNED });
  });
});

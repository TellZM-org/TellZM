import { beforeEach, describe, expect, it, vi } from "vitest";
import { workflowV2 } from "@axon/shared-types";

const plan = vi.hoisted(() => ({ allowed: true }));
vi.mock("../../../../edition/entitlements.js", async (original) => ({
  ...(await original<typeof import("../../../../edition/entitlements.js")>()),
  assertCapability: async () => (plan.allowed ? { ok: true } : { ok: false, error: { error: "PLAN_CAPABILITY_REQUIRED", message: "no" } }),
  checkCapabilityRunPause: async () => (plan.allowed ? { paused: false } : { paused: true, planKey: "FREE", reason: "no", upgradeUrl: "" }),
  notifyAutomationPausedOnce: async () => undefined,
}));

import { prisma } from "../../../../__tests__/setup.js";
import { reportSnapshotsQueue } from "../../../../lib/queues.js";
import { duplicateReport } from "../../report.service.js";
import { listDays } from "../read.service.js";
import { deleteSchedule, getScheduleState, putSchedule, saveNow } from "../schedule.service.js";
import { projectTile, reportWorld, tile, user, type ReportWorld } from "./world.js";

const DAILY = { frequency: "daily", timeZone: "Asia/Riyadh" } as const;
let w: ReportWorld;
beforeEach(async () => {
  plan.allowed = true;
  w = await reportWorld();
  await reportSnapshotsQueue.obliterate({ force: true });
});
const row = () => prisma.reportSchedule.findUniqueOrThrow({ where: { reportId: w.report.id } });
const put = (input: { frequency: "daily" | "weekly"; timeZone: string } = DAILY, by = w.owner.id) => putSchedule(prisma, w.report.id, by, input);

describe("turning saving on", () => {
  it("uses the access of the person, is due at once and queues the first snapshot", async () => {
    const result = await put();
    expect(result).toMatchObject({ data: { on: true, state: "active", ...DAILY, runAs: { id: w.owner.id, name: "Olga Owner" }, keptForYears: 2 } });
    expect((await row()).nextRunAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect((await reportSnapshotsQueue.getJobs()).map((job) => job.data)).toEqual([{ kind: "report", reportId: w.report.id }]);
  });

  it("is refused by the plan; turning off and reading never are", async () => {
    plan.allowed = false;
    expect(await put()).toMatchObject({ error: "PLAN_CAPABILITY_REQUIRED" });
    expect(await prisma.reportSchedule.count()).toBe(0);
    plan.allowed = true;
    await put();
    plan.allowed = false;
    expect(await getScheduleState(prisma, w.report.id)).toMatchObject({ on: true, state: "paused", pausedReason: "plan", nextAt: null });
    expect(await deleteSchedule(prisma, w.report.id)).toEqual({ on: false, keptForYears: 2 });
    expect(await prisma.reportSchedule.count()).toBe(0);
  });
});

describe("a change", () => {
  it("keeps the person and plans the next day in the new zone", async () => {
    await put();
    await prisma.reportSchedule.updateMany({ data: { nextRunAt: new Date(Date.now() + 3_600_000) } });
    const other = await user("Other");
    await put({ frequency: "weekly", timeZone: "UTC" }, other.id);
    const now = await row();
    expect(now).toMatchObject({ frequency: "weekly", timezone: "UTC", runAsUserId: w.owner.id });
    expect(now.nextRunAt.getUTCDay()).toBe(1);
    expect(now.nextRunAt.toISOString()).toMatch(/T00:00:00/);
  });

  it("does not lose a first snapshot that is still due", async () => {
    await put();
    const before = (await row()).nextRunAt;
    await put({ frequency: "weekly", timeZone: "UTC" });
    expect((await row()).nextRunAt).toEqual(before);
  });

  it("after a pause takes the access of the person who turns it on again", async () => {
    await put();
    await prisma.reportSchedule.updateMany({ data: { enabled: false, pausedReason: "person_left", missedInRow: 2 } });
    expect(await getScheduleState(prisma, w.report.id)).toMatchObject({ state: "paused", pausedReason: "person_left" });
    expect(await put(DAILY, w.partial.id)).toMatchObject({ data: { state: "active", pausedReason: null, missedInRow: 0, runAs: { id: w.partial.id } } });
  });
});

describe("the history", () => {
  it("stays when saving is turned off, and a copy of the report starts empty", async () => {
    await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"));
    await put();
    await saveNow(prisma, w.report.id, w.owner.id);
    const copy = await duplicateReport(prisma, w.report.id, w.owner.id);
    await deleteSchedule(prisma, w.report.id);
    expect(await listDays(prisma, w.report.id, { limit: 5 })).toHaveLength(1);
    if (!("data" in copy) || !copy.data) throw new Error("no copy");
    expect(await listDays(prisma, copy.data.id, { limit: 5 })).toEqual([]);
    expect(await getScheduleState(prisma, copy.data.id)).toMatchObject({ on: false });
  });

  it("saving by hand with saving off uses the zone of the caller, then their own", async () => {
    await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"));
    const today = (zone: string) => ({ data: { day: workflowV2.isoDayInZone(new Date(), zone) } });
    // These two are 25 hours apart, so they never have the same day.
    const [east, west] = ["Pacific/Kiritimati", "Pacific/Pago_Pago"] as const;
    expect(await saveNow(prisma, w.report.id, w.owner.id, east)).toEqual(today(east));
    expect(await saveNow(prisma, w.report.id, w.owner.id, west)).toEqual(today(west));
    await prisma.user.update({ where: { id: w.owner.id }, data: { timezone: east } });
    expect(await saveNow(prisma, w.report.id, w.owner.id)).toEqual(today(east));
    await put({ frequency: "daily", timeZone: west });
    expect(await saveNow(prisma, w.report.id, w.owner.id, east)).toEqual(today(west));
  });

  it("says when it was last saved, also after saving was turned off and on", async () => {
    await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"));
    await put();
    expect(await getScheduleState(prisma, w.report.id)).toMatchObject({ lastSavedAt: null });
    await saveNow(prisma, w.report.id, w.owner.id);
    await deleteSchedule(prisma, w.report.id);
    await put();
    const { savedAt } = await prisma.reportSnapshot.findFirstOrThrow();
    expect(await getScheduleState(prisma, w.report.id)).toMatchObject({ lastSavedAt: savedAt.toISOString() });
  });

  it("saving by hand uses the day of the report's zone, once", async () => {
    expect(await saveNow(prisma, w.report.id, w.owner.id)).toMatchObject({ error: "NO_TILES" });
    await tile(w.report.id, "NUMBER_TILE", projectTile("tasks_created"));
    await put({ frequency: "daily", timeZone: "Pacific/Kiritimati" });
    const day = workflowV2.isoDayInZone(new Date(), "Pacific/Kiritimati");
    expect(await saveNow(prisma, w.report.id, w.owner.id)).toEqual({ data: { day } });
    expect(await saveNow(prisma, w.report.id, w.owner.id)).toEqual({ data: { day } });
    expect((await listDays(prisma, w.report.id, { limit: 5 })).map((d) => d.day)).toEqual([day]);
  });
});

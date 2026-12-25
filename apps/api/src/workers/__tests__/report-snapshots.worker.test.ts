import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { reportSnapshotsQueue } from "../../lib/queues.js";
import { closeAllWorkers } from "../../lib/worker-factory.js";
import { projectTile, reportWorld, tile, type ReportWorld } from "../../services/reports/snapshots/__tests__/world.js";
import { saveSnapshot } from "../../services/reports/snapshots/save.service.js";
import { SNAPSHOT_JOB_OPTIONS } from "../../services/reports/snapshots/queue.js";

// The real worker over real Redis: jobs of several reports and twice the same report.

let w: ReportWorld;
beforeEach(async () => {
  w = await reportWorld();
  await reportSnapshotsQueue.obliterate({ force: true });
});
afterAll(() => closeAllWorkers(10_000));

async function dueReport(id: string, config: object) {
  const report = await prisma.report.create({ data: { id, workspaceId: w.workspace.id, name: id, createdById: w.owner.id } });
  await tile(report.id, "NUMBER_TILE", config);
  await prisma.reportSchedule.create({ data: { reportId: id, nextRunAt: new Date(), runAsUserId: w.owner.id } });
}
const good = projectTile("tasks_created");
const broken = { sourceKind: "data_tables", metric: "record_count", timeRange: {} };

describe("the worker", () => {
  it("saves each due report once although one fails and one is queued twice", async () => {
    await dueReport("a", good);
    await dueReport("b", good);
    await dueReport("broken", broken);
    await import("../report-snapshots.worker.js");
    const quick = { ...SNAPSHOT_JOB_OPTIONS, backoff: { type: "fixed", delay: 50 } };
    await reportSnapshotsQueue.addBulk(["a", "a", "broken", "b"].map((reportId) => ({ name: "report", data: { kind: "report", reportId }, opts: quick })));
    await vi.waitFor(async () => {
      expect(await reportSnapshotsQueue.getFailedCount()).toBe(1);
      expect(await prisma.reportSnapshot.count()).toBe(2);
      expect(await reportSnapshotsQueue.getJobCountByTypes("active", "waiting", "delayed")).toBe(0);
    }, { timeout: 20_000, interval: 100 });
    expect((await prisma.reportSnapshot.findMany()).map((s) => s.reportId).sort()).toEqual(["a", "b"]);
    const [failed] = await reportSnapshotsQueue.getFailed();
    expect(failed).toMatchObject({ data: { reportId: "broken" }, attemptsMade: 3 });
  }, 30_000);

  it("the tick alone brings a due report to its snapshot", async () => {
    await dueReport("c", good);
    await import("../report-snapshots.worker.js");
    await reportSnapshotsQueue.add("report-snapshot-tick", { kind: "tick" });
    await vi.waitFor(async () => expect(await prisma.reportSnapshot.count({ where: { reportId: "c" } })).toBe(1), { timeout: 20_000, interval: 100 });
  }, 30_000);
});

it("a save that breaks off leaves nothing behind, and the next try completes it", async () => {
  await tile(w.report.id, "NUMBER_TILE", good);
  const input = { reportId: w.report.id, workspaceId: w.workspace.id, day: "2026-05-04", timeZone: "UTC", runAsUserId: w.owner.id, replace: false };
  // The invalid date fails inside the transaction, after the snapshot was written.
  const schedule = { id: "none", nextRunAt: new Date(), frequency: "daily", timezone: "UTC" };
  await expect(saveSnapshot(prisma, { ...input, planned: { schedule, nextRunAt: new Date(Number.NaN) } })).rejects.toThrow();
  expect(await prisma.reportSnapshot.count()).toBe(0);
  expect(await saveSnapshot(prisma, input)).toBe("saved");
});

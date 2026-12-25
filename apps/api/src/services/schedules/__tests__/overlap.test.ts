import { prisma } from "@axon/db";
import { Worker } from "bullmq";
import { Worker as OldWorker } from "bullmq-v5";
import { afterEach, expect, it } from "vitest";
import { CANONICAL_OWNER_ID, CANONICAL_WORKSPACE_ID, seedCanonicalWorkspace } from "../../../__tests__/fixtures.js";
import {
  builtIn,
  GOOGLE_SHEETS_QUEUE,
  googleSheetsSchedule,
  scheduleKey,
} from "../../../lib/schedules.js";
import { reconcileSchedules } from "../reconcile.service.js";
import {
  closeAll,
  type Closable,
  connectionOptions,
  newQueue,
  oldQueue,
  passDeps,
  type Payload,
  schedulerKeys,
  sleep,
  slotOf,
} from "./helpers.js";

const PREFIX = `axon-overlap-test-${process.pid}`;
const QUEUE = "overlap-queue";
const EVERY = 1000;
const WINDOW_MS = 10_000;

// The calls the old program makes at its start, as before the upgrade.
const OLD_CALLS = [
  { name: "overlap-a", jobId: "overlap-a", data: { kind: "a" } },
  { name: "overlap-b", jobId: "overlap-b", data: { kind: "b" } },
];

const SCHEDULES = OLD_CALLS.map((call) =>
  builtIn({
    queue: QUEUE,
    name: call.name,
    jobId: call.jobId,
    data: call.data,
    timing: { every: EVERY },
    options: { removeOnComplete: 50, removeOnFail: 50 },
  }),
);

type Run = { by: "old" | "new"; id: string; name: string; data: string };

const opened: Closable[] = [];

afterEach(async () => {
  await closeAll(opened);
});

async function seedSheetsMapping(intervalMinutes: number): Promise<string> {
  await seedCanonicalWorkspace(prisma);
  const integration = await prisma.integration.create({
    data: {
      workspaceId: CANONICAL_WORKSPACE_ID,
      provider: "GOOGLE_SHEETS",
      name: "Sheets",
      config: {},
      credentials: {},
      createdById: CANONICAL_OWNER_ID,
    },
  });
  const mapping = await prisma.integrationMapping.create({
    data: {
      integrationId: integration.id,
      direction: "INBOUND",
      sourceEntity: "sheet",
      targetEntity: "table",
      fieldMap: {},
      config: {
        kind: "pull",
        spreadsheetId: "sheet-1",
        sheetId: 0,
        sheetTitleSnapshot: "Sheet1",
        targetBaseTableId: "table-1",
        keyColumnIndex: 0,
        onMissing: "keep",
        intervalMinutes,
        columnMap: [{ columnIndex: 0, baseFieldId: "field-1", lastHeader: "Name" }],
        maxRows: 100,
      },
      status: "active",
    },
  });
  return mapping.id;
}

it(
  "no slot runs twice while an old and a new worker share the queue and the passes repeat",
  async () => {
    const old = oldQueue(QUEUE, PREFIX, opened);
    for (const call of OLD_CALLS) {
      await old.add(call.name, call.data, {
        jobId: call.jobId,
        repeat: { every: EVERY },
        removeOnComplete: 50,
        removeOnFail: 50,
      });
    }

    const runs: Run[] = [];
    const oldWorker = new OldWorker<Payload>(
      QUEUE,
      async (job) => {
        runs.push({ by: "old", id: job.id ?? "", name: job.name, data: JSON.stringify(job.data) });
      },
      { connection: connectionOptions(), prefix: PREFIX },
    );
    opened.push(oldWorker);
    const newWorker = new Worker<Payload>(
      QUEUE,
      async (job) => {
        runs.push({ by: "new", id: job.id ?? "", name: job.name, data: JSON.stringify(job.data) });
      },
      { connection: connectionOptions(), prefix: PREFIX },
    );
    opened.push(newWorker);

    const failedFindings: string[] = [];
    let passes = 0;
    const deadline = Date.now() + WINDOW_MS;
    while (Date.now() < deadline) {
      const report = await reconcileSchedules(prisma, { scope: "all" }, passDeps(PREFIX, SCHEDULES));
      passes += 1;
      for (const finding of report.findings) {
        if (finding.state === "failed") failedFindings.push(finding.message ?? finding.key);
      }
      // Pacing between passes, not a wait for a condition.
      await sleep(100);
    }
    await Promise.all([oldWorker.close(), newWorker.close()]);

    expect(failedFindings, "a pass reported a failed schedule").toEqual([]);
    expect(passes, "passes during the window").toBeGreaterThanOrEqual(5);

    const runCount = new Map<string, number>();
    for (const run of runs) runCount.set(run.id, (runCount.get(run.id) ?? 0) + 1);
    expect(
      [...runCount].filter(([, count]) => count > 1).map(([id]) => id),
      "jobs that ran more than once",
    ).toEqual([]);

    const slotCount = new Map<string, number>();
    for (const run of runs) {
      const slot = slotOf(run.id);
      expect(Number.isFinite(slot), `job ${run.id} has no slot time`).toBe(true);
      const key = `${run.name}@${slot}`;
      slotCount.set(key, (slotCount.get(key) ?? 0) + 1);
    }
    expect(
      [...slotCount].filter(([, count]) => count > 1).map(([key]) => key),
      "slots that ran more than once",
    ).toEqual([]);

    for (const call of OLD_CALLS) {
      expect(runs.filter((run) => run.name === call.name).length, `${call.name} ran`).toBeGreaterThanOrEqual(5);
    }

    const expectedData = new Map(OLD_CALLS.map((call) => [call.name, JSON.stringify(call.data)] as const));
    expect(
      runs.filter((run) => run.by === "new" && run.data !== expectedData.get(run.name)).map((run) => run.id),
      "data of jobs of the new worker",
    ).toEqual([]);

    expect(await schedulerKeys(newQueue(QUEUE, PREFIX, opened))).toEqual(SCHEDULES.map((s) => s.key).sort());
  },
  40_000,
);

it(
  "an interval changed by the old program leaves one Google Sheets schedule with the data after the pass",
  async () => {
    const mappingId = await seedSheetsMapping(15);
    const jobId = `mapping:${mappingId}`;
    const old = oldQueue(GOOGLE_SHEETS_QUEUE, PREFIX, opened);
    const shared = { removeOnComplete: 20, removeOnFail: 20 };
    await old.add("sync", { mappingId }, { jobId, repeat: { every: 5 * 60_000 }, ...shared });
    await old.add("sync", { mappingId }, { jobId, repeat: { every: 15 * 60_000 }, ...shared });

    const queue = newQueue(GOOGLE_SHEETS_QUEUE, PREFIX, opened);
    expect(await queue.getJobSchedulers(), "the old program leaves two entries").toHaveLength(2);

    const fiveMinutesKey = scheduleKey("sync", jobId, { every: 5 * 60_000 });
    const report = await reconcileSchedules(prisma, { scope: "google-sheets" }, passDeps(PREFIX, []));
    expect(report.findings.find((finding) => finding.key === fiveMinutesKey)?.state).toBe("unexpected");

    const expected = googleSheetsSchedule(mappingId, 15);
    const schedulers = await queue.getJobSchedulers();
    expect(schedulers.map((scheduler) => scheduler.key)).toEqual([expected.key]);
    expect(schedulers[0]?.every).toBe(15 * 60_000);
    expect(schedulers[0]?.template?.data).toEqual({ mappingId });
  },
  30_000,
);

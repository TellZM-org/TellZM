import { prisma } from "@axon/db";
import { Queue, Worker } from "bullmq";
import { Queue as QueueV5 } from "bullmq-v5";
import { createServer, type Socket } from "node:net";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { CANONICAL_OWNER_ID, CANONICAL_WORKSPACE_ID, seedCanonicalWorkspace } from "../../../__tests__/fixtures.js";
import { parseRedisUrl } from "../../../lib/redis-connection.js";
import {
  builtIn,
  CORE_SCHEDULES,
  GOOGLE_SHEETS_QUEUE,
  googleSheetsSchedule,
  registerSchedule,
  type ScheduleDefinition,
} from "../../../lib/schedules.js";
import { inspectSchedules, reconcileSchedules, type ScheduleDeps } from "../reconcile.service.js";

const PREFIX = `axon-reconcile-test-${process.pid}`;
const DAY_MS = 24 * 60 * 60 * 1000;

const FAST_JOB_ID = "fast-tick";
const DAILY_JOB_ID = "daily-tick";

const FAST = builtIn({
  queue: `reconcile-fast-${process.pid}`,
  name: "fast-tick",
  jobId: FAST_JOB_ID,
  data: { kind: "fast" },
  timing: { every: 1000 },
  options: { removeOnComplete: 5, removeOnFail: 5 },
});
const DAILY = builtIn({
  queue: `reconcile-daily-${process.pid}`,
  name: "daily-tick",
  jobId: DAILY_JOB_ID,
  data: { kind: "daily" },
  timing: { every: DAY_MS },
  options: { removeOnComplete: 5, removeOnFail: 5 },
});
const GONE = builtIn({
  queue: FAST.queue,
  name: "gone-tick",
  jobId: "gone-tick",
  data: { kind: "gone" },
  timing: { every: 1000 },
});

const opened: { close(): Promise<unknown> }[] = [];

function redisUrl(): string {
  const url = process.env["REDIS_URL"];
  if (!url) throw new Error("REDIS_URL is not set: the test setup starts Redis and exports it");
  return url;
}

function v5Queue(name: string): QueueV5 {
  const queue = new QueueV5(name, { connection: parseRedisUrl(redisUrl()), prefix: PREFIX });
  opened.push(queue);
  return queue;
}

function v6Queue(name: string): Queue {
  const queue = new Queue(name, { connection: parseRedisUrl(redisUrl()), prefix: PREFIX });
  opened.push(queue);
  return queue;
}

function deps(schedules: readonly ScheduleDefinition[]): ScheduleDeps {
  return { schedules, redisUrl: redisUrl(), prefix: PREFIX };
}

async function keysOf(queue: string): Promise<string[]> {
  return (await v6Queue(queue).getJobSchedulers()).map((scheduler) => scheduler.key);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(condition: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("the condition was not reached in time");
    await sleep(50);
  }
}

/** Waits until just after the next whole second, so a schedule written and registered now shares its next run. */
async function startOfSecondWindow(): Promise<void> {
  await sleep(1000 - (Date.now() % 1000) + 50);
}

function pullConfig(intervalMinutes: number) {
  return {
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
  };
}

async function seedMapping(status = "active", intervalMinutes = 15): Promise<string> {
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
      config: pullConfig(intervalMinutes),
      status,
    },
  });
  return mapping.id;
}

/** The mapping row as the database holds it now, with the type Prisma gives a read. */
async function rowOf(id: string) {
  const [row] = await prisma.integrationMapping.findMany({ where: { id } });
  if (!row) throw new Error(`mapping ${id} is missing`);
  return row;
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(opened.splice(0).map((item) => item.close()));
});

afterAll(async () => {
  await Promise.all(opened.splice(0).map((item) => item.close()));
});

describe("reconcileSchedules: version 5 entries", () => {
  it("keeps the key and the next run of a version 5 schedule, and every run of a version 6 worker has its data", async () => {
    await startOfSecondWindow();
    await v5Queue(FAST.queue).add(FAST.name, FAST.data, {
      jobId: FAST_JOB_ID,
      repeat: { every: 1000 },
      removeOnComplete: 5,
      removeOnFail: 5,
    });
    const [before] = await v6Queue(FAST.queue).getJobSchedulers();
    expect(before?.key).toBe(FAST.key);

    const report = await reconcileSchedules(prisma, { scope: "all" }, deps([FAST]));
    expect(report.findings.find((item) => item.key === FAST.key)?.state).toBe("incomplete");

    const after = await v6Queue(FAST.queue).getJobSchedulers();
    expect(after.map((scheduler) => scheduler.key)).toEqual([FAST.key]);
    expect(after[0]?.next).toBe(before?.next);

    const seen: unknown[] = [];
    const worker = new Worker(
      FAST.queue,
      async (job) => {
        seen.push(job.data);
      },
      { connection: parseRedisUrl(redisUrl()), prefix: PREFIX },
    );
    opened.push(worker);
    await waitFor(() => seen.length >= 3, 15_000);
    expect(seen.slice(0, 3)).toEqual([FAST.data, FAST.data, FAST.data]);
  }, 30_000);

  it("a daily schedule over a version 5 entry does not run at the change", async () => {
    await v5Queue(DAILY.queue).add(DAILY.name, DAILY.data, {
      jobId: DAILY_JOB_ID,
      repeat: { every: DAY_MS },
      removeOnComplete: 5,
      removeOnFail: 5,
    });
    const [before] = await v6Queue(DAILY.queue).getJobSchedulers();

    await reconcileSchedules(prisma, { scope: "all" }, deps([DAILY]));

    const queue = v6Queue(DAILY.queue);
    const [after] = await queue.getJobSchedulers();
    expect(after?.next).toBe(before?.next);
    expect(await queue.getWaitingCount()).toBe(0);
    expect(await queue.getActiveCount()).toBe(0);
  });
});

describe("reconcileSchedules: the change", () => {
  it("a daily schedule on an empty Redis does not run at the change", async () => {
    await reconcileSchedules(prisma, { scope: "all" }, deps([DAILY]));
    const queue = v6Queue(DAILY.queue);
    const [scheduler] = await queue.getJobSchedulers();
    expect(scheduler?.key).toBe(DAILY.key);
    expect(scheduler?.next).toBeGreaterThan(Date.now());
    expect(await queue.getWaitingCount()).toBe(0);
    expect(await queue.getActiveCount()).toBe(0);
  });

  it("adds a missing schedule and reports it as missing", async () => {
    const report = await reconcileSchedules(prisma, { scope: "all" }, deps([FAST]));
    expect(report.counts.missing).toBe(1);
    expect(await keysOf(FAST.queue)).toEqual([FAST.key]);
  });

  it("removes an unexpected schedule together with its waiting job", async () => {
    await registerSchedule(v6Queue(FAST.queue), GONE);
    expect(await v6Queue(FAST.queue).getDelayedCount()).toBe(1);

    const report = await reconcileSchedules(prisma, { scope: "all" }, deps([FAST]));
    expect(report.findings.find((item) => item.key === GONE.key)?.state).toBe("unexpected");

    expect(await keysOf(FAST.queue)).toEqual([FAST.key]);
    const delayed = await v6Queue(FAST.queue).getJobs(["delayed"]);
    expect(delayed.map((job) => job.name)).toEqual([FAST.name]);
  });

  it("a second pass finds everything ok", async () => {
    await reconcileSchedules(prisma, { scope: "all" }, deps([FAST, DAILY]));
    const second = await reconcileSchedules(prisma, { scope: "all" }, deps([FAST, DAILY]));
    expect(second.counts.ok).toBe(2);
    expect(second.findings.every((item) => item.state === "ok")).toBe(true);
  });

  it("four passes at once leave one entry for each schedule", async () => {
    const passDeps = deps([FAST, DAILY]);
    await Promise.all([1, 2, 3, 4].map(() => reconcileSchedules(prisma, { scope: "all" }, passDeps)));
    expect(await keysOf(FAST.queue)).toEqual([FAST.key]);
    expect(await keysOf(DAILY.queue)).toEqual([DAILY.key]);
  });

  it("the google-sheets scope leaves the built-in queues alone", async () => {
    const OTHER = builtIn({
      queue: FAST.queue,
      name: "other-tick",
      jobId: "other-tick",
      data: {},
      timing: { every: 1000 },
    });
    await registerSchedule(v6Queue(FAST.queue), OTHER);
    const mappingId = await seedMapping("active", 15);

    await reconcileSchedules(prisma, { scope: "google-sheets" }, deps([FAST]));

    expect(await keysOf(FAST.queue)).toEqual([OTHER.key]);
    expect(await keysOf(GOOGLE_SHEETS_QUEUE)).toEqual([googleSheetsSchedule(mappingId, 15).key]);
  });
});

describe("reconcileSchedules: failures", () => {
  it("a failing database rejects and removes nothing", async () => {
    await registerSchedule(v6Queue(FAST.queue), GONE);
    vi.spyOn(prisma.integrationMapping, "findMany").mockRejectedValueOnce(new Error("database is down"));

    await expect(reconcileSchedules(prisma, { scope: "all" }, deps([FAST]))).rejects.toThrow("database is down");
    expect(await keysOf(FAST.queue)).toEqual([GONE.key]);
  });

  it("rejects within 15 seconds when Redis cannot be reached", async () => {
    const started = Date.now();
    await expect(
      reconcileSchedules(prisma, { scope: "all" }, { schedules: [FAST], redisUrl: "redis://127.0.0.1:1", prefix: PREFIX }),
    ).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it("rejects within 15 seconds when Redis accepts the connection and never answers", async () => {
    const sockets: Socket[] = [];
    const server = createServer((socket) => {
      sockets.push(socket);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("the test server has no port");
    try {
      const started = Date.now();
      await expect(
        inspectSchedules(prisma, { schedules: [FAST], redisUrl: `redis://127.0.0.1:${address.port}`, prefix: PREFIX }),
      ).rejects.toThrow("did not answer");
      expect(Date.now() - started).toBeLessThan(15_000);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 30_000);
});

describe("reconcileSchedules: schedules without data", () => {
  it("after one pass every built-in schedule is ok, the four without data included", async () => {
    await reconcileSchedules(prisma, { scope: "all" }, deps(CORE_SCHEDULES));
    const report = await inspectSchedules(prisma, deps(CORE_SCHEDULES));
    for (const definition of CORE_SCHEDULES) {
      const finding = report.findings.find((item) => item.queue === definition.queue && item.key === definition.key);
      expect(finding?.state, definition.queue).toBe("ok");
    }
  }, 60_000);
});

describe("reconcileSchedules: the settling after the writes", () => {
  it("a sync the first read showed paused, and the database shows active after the writes, gets its schedule", async () => {
    const id = await seedMapping("paused", 15);
    const paused = await rowOf(id);
    await registerSchedule(v6Queue(GOOGLE_SHEETS_QUEUE), googleSheetsSchedule(id, 15));
    vi.spyOn(prisma.integrationMapping, "findMany").mockResolvedValueOnce([paused]).mockResolvedValue([{ ...paused, status: "active" }]);

    await reconcileSchedules(prisma, { scope: "google-sheets" }, deps([]));

    expect(await keysOf(GOOGLE_SHEETS_QUEUE)).toEqual([googleSheetsSchedule(id, 15).key]);
  });

  it("first 15 minutes, then 30 after the writes: only the 30 minute schedule is left", async () => {
    const id = await seedMapping("active", 15);
    const at15 = await rowOf(id);
    const at30 = await prisma.integrationMapping.update({
      where: { id },
      data: { config: pullConfig(30) },
    });
    vi.spyOn(prisma.integrationMapping, "findMany").mockResolvedValueOnce([at15]).mockResolvedValue([at30]);

    await reconcileSchedules(prisma, { scope: "google-sheets" }, deps([]));

    expect(await keysOf(GOOGLE_SHEETS_QUEUE)).toEqual([googleSheetsSchedule(id, 30).key]);
  });

  it("first active, then paused after the writes: no schedule is left", async () => {
    const id = await seedMapping("active", 15);
    const active = await rowOf(id);
    vi.spyOn(prisma.integrationMapping, "findMany").mockResolvedValueOnce([active]).mockResolvedValue([{ ...active, status: "paused" }]);

    await reconcileSchedules(prisma, { scope: "google-sheets" }, deps([]));

    expect(await keysOf(GOOGLE_SHEETS_QUEUE)).toEqual([]);
  });
});

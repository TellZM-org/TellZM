import { Queue } from "bullmq";
import { Queue as QueueV5 } from "bullmq-v5";
import { Redis } from "ioredis";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  CORE_SCHEDULES,
  GOOGLE_SHEETS_QUEUE,
  builtIn,
  googleSheetsSchedule,
  nextMultiple,
  registerSchedule,
  type ScheduleDefinition,
} from "../schedules.js";

const PREFIX = `axon-schedules-test-${process.pid}`;
const DAY = 24 * 60 * 60 * 1000;

/** One `add` with `repeat`, as the workers wrote it before this release. The values are written out here on purpose. */
type OldAdd = {
  queue: string;
  name: string;
  jobId: string | null;
  data: Record<string, unknown>;
  every: number;
  keep: number | null;
};

const DATA_EXPORT_SWEEP: OldAdd = {
  queue: "data-export",
  name: "expire-sweep",
  jobId: "data-export-expire-sweep",
  data: { kind: "expire-sweep" },
  every: DAY,
  keep: 100,
};

const OLD_ADDS: OldAdd[] = [
  { queue: "heartbeat", name: "heartbeat-tick", jobId: "heartbeat-tick", data: { kind: "ping" }, every: 300_000, keep: 100 },
  { queue: "integration-schedule", name: "integration-schedule-tick", jobId: "integration-schedule-tick", data: { kind: "tick" }, every: 30_000, keep: 100 },
  { queue: "page-schedule", name: "check-schedules", jobId: null, data: {}, every: 60_000, keep: null },
  { queue: "process-sla", name: "check-sla", jobId: "process-sla-recurring", data: {}, every: 1_800_000, keep: 10 },
  { queue: "wiki-staleness", name: "check-staleness", jobId: null, data: {}, every: DAY, keep: null },
  { queue: "process-metrics", name: "process-metrics-daily", jobId: "process-metrics-daily", data: { kind: "daily-rollup" }, every: DAY, keep: 100 },
  { queue: "mcp-retention", name: "mcp-retention-daily", jobId: "mcp-retention-daily", data: { kind: "retention-sweep" }, every: DAY, keep: 100 },
  { queue: "soft-delete-purge", name: "soft-delete-purge-daily", jobId: "soft-delete-purge-daily", data: { kind: "purge" }, every: DAY, keep: 100 },
  { queue: "draft-revision-prune", name: "draft-revision-prune-daily", jobId: "draft-revision-prune-daily", data: { kind: "prune-sweep" }, every: DAY, keep: 100 },
  DATA_EXPORT_SWEEP,
  { queue: "invite-expiry", name: "invite-expiry-daily", jobId: "invite-expiry-daily", data: { kind: "sweep" }, every: DAY, keep: 100 },
  { queue: "auth-cleanup", name: "auth-cleanup-daily", jobId: "auth-cleanup-daily", data: { kind: "sweep" }, every: DAY, keep: 100 },
];

/** Schedules the workers registered with `upsertJobScheduler`: the name itself is the key. */
const OLD_UPSERTS: { queue: string; name: string; every: number }[] = [
  { queue: "workflow-schedule", name: "workflow-schedule-tick", every: 60_000 },
];

const OLD_SHEETS: { mappingId: string; jobId: string; minutes: number; every: number }[] = [
  { mappingId: "cmsheetsexample1", jobId: "mapping:cmsheetsexample1", minutes: 15, every: 900_000 },
  { mappingId: "cmsheetsexample2", jobId: "mapping:cmsheetsexample2", minutes: 1440, every: DAY },
];

let redis: Redis | null = null;
const opened: { close(): Promise<unknown> }[] = [];

function redisUrl(): string {
  const url = process.env["REDIS_URL"];
  if (!url) throw new Error("REDIS_URL is not set: the test setup starts Redis and exports it");
  return url;
}

function client(): Redis {
  redis ??= new Redis(redisUrl());
  return redis;
}

function connection(): { host: string; port: number; username?: string; password?: string } {
  const parsed = new URL(redisUrl());
  return {
    host: parsed.hostname,
    port: Number(parsed.port) || 6379,
    username: parsed.username || undefined,
    password: parsed.password || undefined,
  };
}

function v5Queue(name: string): QueueV5 {
  const queue = new QueueV5(name, { connection: connection(), prefix: PREFIX });
  opened.push(queue);
  return queue;
}

function v6Queue(name: string): Queue {
  const queue = new Queue(name, { connection: connection(), prefix: PREFIX });
  opened.push(queue);
  return queue;
}

/** The repeat entries of one queue as BullMQ stores them: the member is the key, the score the next run. */
async function storedRepeats(queue: string): Promise<{ member: string; score: number }[]> {
  const rows = await client().zrange(`${PREFIX}:${queue}:repeat`, 0, -1, "WITHSCORES");
  const stored: { member: string; score: number }[] = [];
  for (let i = 0; i + 1 < rows.length; i += 2) {
    stored.push({ member: rows[i]!, score: Number(rows[i + 1]) });
  }
  return stored;
}

async function addAsBefore(row: OldAdd): Promise<void> {
  await v5Queue(row.queue).add(row.name, row.data, {
    repeat: { every: row.every },
    ...(row.jobId === null ? {} : { jobId: row.jobId }),
    ...(row.keep === null ? {} : { removeOnComplete: row.keep, removeOnFail: row.keep }),
  });
}

function coreSchedule(queue: string): ScheduleDefinition {
  const found = CORE_SCHEDULES.find((schedule) => schedule.queue === queue);
  if (!found) throw new Error(`No core schedule on queue "${queue}"`);
  return found;
}

afterEach(async () => {
  await Promise.all(opened.splice(0).map((queue) => queue.close()));
  if (redis) {
    const keys = await redis.keys(`${PREFIX}:*`);
    if (keys.length > 0) await redis.del(...keys);
  }
});

afterAll(async () => {
  await redis?.quit();
  redis = null;
});

describe("schedule keys carry over from version 5", () => {
  it.each(OLD_ADDS)("$queue keeps the key that version 5 stored, with its timing", async (row) => {
    await addAsBefore(row);
    const definition = coreSchedule(row.queue);
    expect(definition.name).toBe(row.name);
    expect(definition.timing).toEqual({ every: row.every });
    expect((await storedRepeats(row.queue)).map((stored) => stored.member)).toEqual([definition.key]);
  });

  it.each(OLD_UPSERTS)("$queue keeps the name that version 5 used as its key", async (row) => {
    await v5Queue(row.queue).upsertJobScheduler(row.name, { every: row.every });
    const definition = coreSchedule(row.queue);
    expect(definition.key).toBe(row.name);
    expect((await storedRepeats(row.queue)).map((stored) => stored.member)).toEqual([row.name]);
  });

  // Never registered by version 5. The key is what the environments hold, so it stands here as text.
  it("the tick of the report snapshots keeps its key and its timing", () => {
    expect(coreSchedule("report-snapshots")).toMatchObject({
      name: "report-snapshot-tick", key: "859574c8542f696be89d1f55e6e88296", timing: { every: 300_000 }, data: { kind: "tick" },
    });
  });

  it.each(OLD_SHEETS)("a Google Sheets sync ($mappingId) keeps the key that version 5 stored", async (row) => {
    await v5Queue(GOOGLE_SHEETS_QUEUE).add(
      "sync",
      { mappingId: row.mappingId },
      { repeat: { every: row.every }, jobId: row.jobId, removeOnComplete: 20, removeOnFail: 20 },
    );
    const definition = googleSheetsSchedule(row.mappingId, row.minutes);
    expect((await storedRepeats(GOOGLE_SHEETS_QUEUE)).map((stored) => stored.member)).toEqual([definition.key]);
  });

  it("a cron schedule keeps its key, and version 6 registers it under the same one", async () => {
    const pattern = "0 * * * *";
    await v5Queue("cron-check").add(
      "demo-sandbox-prune-tick",
      { kind: "prune" },
      { jobId: "demo-sandbox-prune-tick", repeat: { pattern }, removeOnComplete: 50, removeOnFail: 50 },
    );
    const definition = builtIn({
      queue: "cron-check",
      name: "demo-sandbox-prune-tick",
      jobId: "demo-sandbox-prune-tick",
      data: { kind: "prune" },
      timing: { pattern },
    });
    expect((await storedRepeats("cron-check")).map((stored) => stored.member)).toEqual([definition.key]);
    await registerSchedule(v6Queue("cron-check"), definition);
    expect((await storedRepeats("cron-check")).map((stored) => stored.member)).toEqual([definition.key]);
  });

  it("keys are unique within each queue", () => {
    const pairs = CORE_SCHEDULES.map((schedule) => `${schedule.queue}\n${schedule.key}`);
    expect(new Set(pairs).size).toBe(pairs.length);
  });

  it("registering over a version 5 schedule keeps its key, its next run and its data", async () => {
    await addAsBefore(DATA_EXPORT_SWEEP);
    const before = await storedRepeats("data-export");
    expect(before).toHaveLength(1);

    const definition = coreSchedule("data-export");
    const queue = v6Queue("data-export");
    await registerSchedule(queue, definition);

    expect(await storedRepeats("data-export")).toEqual(before);
    const [scheduler] = await queue.getJobSchedulers();
    expect(scheduler?.template?.data).toEqual(definition.data);
  });

  it("a new daily schedule first runs at the next multiple of 24 h, and no job waits", async () => {
    const queue = v6Queue("process-metrics");
    const definition = coreSchedule("process-metrics");
    await registerSchedule(queue, definition);

    const [scheduler] = await queue.getJobSchedulers();
    expect(scheduler?.key).toBe(definition.key);
    expect(scheduler?.next).toBe(nextMultiple(DAY));
    expect(await queue.getWaitingCount()).toBe(0);
    expect(await queue.getDelayedCount()).toBe(1);
  });
});

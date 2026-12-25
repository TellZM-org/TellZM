import { prisma } from "@axon/db";
import { Queue } from "bullmq";
import { Queue as QueueV5 } from "bullmq-v5";
import { Redis } from "ioredis";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { CANONICAL_OWNER_ID, CANONICAL_WORKSPACE_ID, seedCanonicalWorkspace } from "../../../__tests__/fixtures.js";
import { parseRedisUrl } from "../../../lib/redis-connection.js";
import {
  builtIn,
  GOOGLE_SHEETS_QUEUE,
  googleSheetsSchedule,
  registerSchedule,
  type ScheduleDefinition,
} from "../../../lib/schedules.js";
import { inspectSchedules, type ScheduleDeps } from "../reconcile.service.js";

const PREFIX = `axon-inspect-test-${process.pid}`;
const QUEUE = `inspect-queue-${process.pid}`;
const TICK = builtIn({
  queue: QUEUE,
  name: "tick",
  jobId: "tick",
  data: { kind: "tick" },
  timing: { every: 60_000 },
  options: { removeOnComplete: 5, removeOnFail: 5 },
});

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

/** Every key under the test prefix, with its serialised value, in key order. */
async function dumpAll(): Promise<[string, string][]> {
  const keys = (await client().keys(`${PREFIX}:*`)).sort();
  const dumps: [string, string][] = [];
  for (const key of keys) dumps.push([key, await client().dump(key)]);
  return dumps;
}

async function seedMapping(status: string, intervalMinutes: number): Promise<string> {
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
      status,
    },
  });
  return mapping.id;
}

afterEach(async () => {
  await Promise.all(opened.splice(0).map((queue) => queue.close()));
});

afterAll(async () => {
  await redis?.quit();
  redis = null;
});

describe("inspectSchedules: the states", () => {
  it("reports a stored schedule that matches as ok", async () => {
    await registerSchedule(v6Queue(QUEUE), TICK);
    const report = await inspectSchedules(prisma, deps([TICK]));
    const finding = report.findings.find((item) => item.key === TICK.key);
    expect(finding?.state).toBe("ok");
    expect(finding?.nextRun).not.toBeNull();
  });

  it("reports an expected schedule that is not stored as missing", async () => {
    const report = await inspectSchedules(prisma, deps([TICK]));
    const finding = report.findings.find((item) => item.key === TICK.key);
    expect(finding?.state).toBe("missing");
    expect(finding?.nextRun).toBeNull();
  });

  it("reports a schedule written by version 5 without its data as incomplete", async () => {
    await v5Queue(QUEUE).add("tick", { kind: "tick" }, { jobId: "tick", repeat: { every: 60_000 }, removeOnComplete: 5, removeOnFail: 5 });
    const report = await inspectSchedules(prisma, deps([TICK]));
    const finding = report.findings.find((item) => item.key === TICK.key);
    expect(finding?.state).toBe("incomplete");
    expect(finding?.nextRun).not.toBeNull();
  });

  it("reports the schedule of a deleted sync as unexpected", async () => {
    const deletedId = "cmdeletedmapping000000001";
    await registerSchedule(v6Queue(GOOGLE_SHEETS_QUEUE), googleSheetsSchedule(deletedId, 15));
    const report = await inspectSchedules(prisma, deps([]));
    const finding = report.findings.find(
      (item) => item.source.kind === "google-sheets" && item.source.mappingId === deletedId,
    );
    expect(finding?.state).toBe("unexpected");
  });

  it("reports the schedule of a paused sync as unexpected", async () => {
    const id = await seedMapping("paused", 15);
    await registerSchedule(v6Queue(GOOGLE_SHEETS_QUEUE), googleSheetsSchedule(id, 15));
    const report = await inspectSchedules(prisma, deps([]));
    expect(report.findings.find((item) => item.key === googleSheetsSchedule(id, 15).key)?.state).toBe("unexpected");
  });

  it("reports a second interval of an active sync as unexpected, and the expected one as missing", async () => {
    const id = await seedMapping("active", 15);
    await registerSchedule(v6Queue(GOOGLE_SHEETS_QUEUE), googleSheetsSchedule(id, 5));
    const report = await inspectSchedules(prisma, deps([]));
    expect(report.findings.find((item) => item.key === googleSheetsSchedule(id, 5).key)?.state).toBe("unexpected");
    expect(report.findings.find((item) => item.key === googleSheetsSchedule(id, 15).key)?.state).toBe("missing");
  });

  it("reports a sync with an interval that is not allowed as failed, with a message", async () => {
    const id = await seedMapping("active", 7);
    const report = await inspectSchedules(prisma, deps([]));
    const finding = report.findings.find(
      (item) => item.source.kind === "google-sheets" && item.source.mappingId === id,
    );
    expect(finding?.state).toBe("failed");
    expect(finding?.message).toContain("7");
    expect(report.counts.failed).toBe(1);
  });
});

describe("inspectSchedules: changes nothing", () => {
  it("leaves every key under the prefix byte for byte the same", async () => {
    await registerSchedule(v6Queue(QUEUE), TICK);
    await v5Queue(`${QUEUE}-old`).add("old", {}, { jobId: "old", repeat: { every: 60_000 } });
    await registerSchedule(v6Queue(GOOGLE_SHEETS_QUEUE), googleSheetsSchedule("cmgone0000000000000000001", 15));

    const before = await dumpAll();
    expect(before.length).toBeGreaterThan(0);
    await inspectSchedules(prisma, deps([TICK]));
    expect(await dumpAll()).toEqual(before);
  });
});

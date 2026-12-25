import { prisma } from "@axon/db";
import type { PullMappingConfig } from "@axon/shared-types";
import type { JobSchedulerJson } from "bullmq";
import { Queue as QueueV5 } from "bullmq-v5";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { CANONICAL_OWNER_ID, CANONICAL_WORKSPACE_ID, seedCanonicalWorkspace } from "../../../__tests__/fixtures.js";
import { closeAllQueues, googleSheetsSyncQueue } from "../../../lib/queues.js";
import { parseRedisUrl } from "../../../lib/redis-connection.js";
import { GOOGLE_SHEETS_QUEUE, googleSheetsSchedule } from "../../../lib/schedules.js";
import { isServiceError, type ServiceResult } from "../../../lib/service-result.js";
import {
  createPullMapping,
  deleteMapping,
  getMapping,
  pauseMapping,
  resumeMapping,
  updateMapping,
} from "../mapping.service.js";

// The schedules of this queue live on the default key prefix, as in production. Every test works on mapping ids
// of its own, and the test setup empties Redis before each test.
const opened: { close(): Promise<unknown> }[] = [];
const ALL_MINUTES = Array.from({ length: 288 }, (_, index) => (index + 1) * 5);

function redisUrl(): string {
  const url = process.env["REDIS_URL"];
  if (!url) throw new Error("REDIS_URL is not set: the test setup starts Redis and exports it");
  return url;
}

/** A queue of the old release, which writes its schedules the old way. */
function writerV5(): QueueV5 {
  const queue = new QueueV5(GOOGLE_SHEETS_QUEUE, { connection: parseRedisUrl(redisUrl()) });
  opened.push(queue);
  return queue;
}

function dataOf<T>(result: ServiceResult<T>): T {
  if (isServiceError(result)) throw new Error(`${result.error}: ${result.message}`);
  return result.data;
}

function mappingIdOf(data: unknown): unknown {
  return typeof data === "object" && data !== null && "mappingId" in data ? data.mappingId : undefined;
}

/** The schedules of one sync: found by an allowed key, or by its data. */
async function schedulesOf(mappingId: string): Promise<JobSchedulerJson[]> {
  const keys = new Set(ALL_MINUTES.map((minutes) => googleSheetsSchedule(mappingId, minutes).key));
  const schedulers = await googleSheetsSyncQueue.getJobSchedulers();
  return schedulers.filter((scheduler) => keys.has(scheduler.key) || mappingIdOf(scheduler.template?.data) === mappingId);
}

function expectExactlyOne(found: JobSchedulerJson[], mappingId: string, minutes: number): void {
  expect(found).toHaveLength(1);
  expect(found[0]?.key).toBe(googleSheetsSchedule(mappingId, minutes).key);
  expect(found[0]?.every).toBe(minutes * 60_000);
  expect(found[0]?.template?.data).toEqual({ mappingId });
}

function pullConfig(tableId: string, intervalMinutes: number): PullMappingConfig {
  return {
    kind: "pull",
    spreadsheetId: "sheet-1",
    sheetId: 0,
    sheetTitleSnapshot: "Sheet1",
    targetBaseTableId: tableId,
    keyColumnIndex: 0,
    onMissing: "keep",
    intervalMinutes,
    columnMap: [{ columnIndex: 0, baseFieldId: "field-1", lastHeader: "Name" }],
    maxRows: 100,
  };
}

/** The workspace, its owner, a Google Sheets integration and a target table. */
async function seedWorkspace(): Promise<string> {
  await seedCanonicalWorkspace(prisma);
  await prisma.integration.create({
    data: {
      workspaceId: CANONICAL_WORKSPACE_ID,
      provider: "GOOGLE_SHEETS",
      name: "Sheets",
      config: {},
      credentials: {},
      createdById: CANONICAL_OWNER_ID,
    },
  });
  const table = await prisma.baseTable.create({
    data: { workspaceId: CANONICAL_WORKSPACE_ID, name: "Contacts", createdById: CANONICAL_OWNER_ID },
  });
  return table.id;
}

/** A mapping row written directly, for the cases that start from a stored state. */
async function seedMapping(tableId: string, status: string, intervalMinutes: number): Promise<string> {
  const integration = await prisma.integration.findFirstOrThrow({ where: { workspaceId: CANONICAL_WORKSPACE_ID } });
  const mapping = await prisma.integrationMapping.create({
    data: {
      integrationId: integration.id,
      direction: "INBOUND",
      sourceEntity: "sheet-1:0",
      targetEntity: `base_table:${tableId}`,
      fieldMap: {},
      config: pullConfig(tableId, intervalMinutes),
      status,
    },
  });
  return mapping.id;
}

async function createSync(tableId: string, intervalMinutes: number): Promise<string> {
  const mapping = dataOf(
    await createPullMapping(prisma, {
      workspaceId: CANONICAL_WORKSPACE_ID,
      userId: CANONICAL_OWNER_ID,
      config: pullConfig(tableId, intervalMinutes),
    }),
  );
  return mapping.id;
}

afterEach(async () => {
  await Promise.all(opened.splice(0).map((queue) => queue.close()));
});

afterAll(async () => {
  await closeAllQueues();
});

describe("Google Sheets schedules through the mapping service", () => {
  it("creating a sync leaves exactly one schedule with its interval and data", async () => {
    const tableId = await seedWorkspace();
    const id = await createSync(tableId, 15);
    expectExactlyOne(await schedulesOf(id), id, 15);
  });

  it("pausing and deleting leave none; resuming brings one back", async () => {
    const tableId = await seedWorkspace();
    const id = await createSync(tableId, 15);

    dataOf(await pauseMapping(prisma, id));
    expect(await schedulesOf(id)).toHaveLength(0);

    dataOf(await resumeMapping(prisma, id));
    expectExactlyOne(await schedulesOf(id), id, 15);

    dataOf(await deleteMapping(prisma, id));
    expect(await schedulesOf(id)).toHaveLength(0);
  });

  it("a paused sync gets no schedule from an interval change, and resumes at the new interval", async () => {
    const tableId = await seedWorkspace();
    const id = await createSync(tableId, 15);
    dataOf(await pauseMapping(prisma, id));

    dataOf(await updateMapping(prisma, id, { intervalMinutes: 30 }));
    expect(await schedulesOf(id)).toHaveLength(0);

    dataOf(await resumeMapping(prisma, id));
    expectExactlyOne(await schedulesOf(id), id, 30);
  });

  it("an interval change leaves exactly one schedule at the new interval", async () => {
    const tableId = await seedWorkspace();
    const id = await createSync(tableId, 15);

    dataOf(await updateMapping(prisma, id, { intervalMinutes: 30 }));
    expectExactlyOne(await schedulesOf(id), id, 30);
  });

  it("resuming a sync whose schedule was first written by version 5 leaves exactly one, with its data", async () => {
    const tableId = await seedWorkspace();
    const id = await seedMapping(tableId, "paused", 15);
    await writerV5().add("sync", { mappingId: id }, {
      jobId: `mapping:${id}`,
      repeat: { every: 15 * 60_000 },
      removeOnComplete: 20,
      removeOnFail: 20,
    });

    dataOf(await resumeMapping(prisma, id));
    expectExactlyOne(await schedulesOf(id), id, 15);
  });

  it("an interval change of a sync whose schedule was first written by version 5 leaves exactly one at the new interval", async () => {
    const tableId = await seedWorkspace();
    const id = await seedMapping(tableId, "active", 15);
    await writerV5().add("sync", { mappingId: id }, {
      jobId: `mapping:${id}`,
      repeat: { every: 15 * 60_000 },
      removeOnComplete: 20,
      removeOnFail: 20,
    });

    dataOf(await updateMapping(prisma, id, { intervalMinutes: 30 }));
    expectExactlyOne(await schedulesOf(id), id, 30);
  });
});

describe("Google Sheets schedules under changes at the same moment", () => {
  it("two interval changes at once, repeated, leave one schedule at the interval the database holds", async () => {
    const tableId = await seedWorkspace();
    const id = await createSync(tableId, 15);
    for (let round = 0; round < 20; round += 1) {
      await Promise.all([
        updateMapping(prisma, id, { intervalMinutes: 15 }),
        updateMapping(prisma, id, { intervalMinutes: 30 }),
      ]);
      const config = dataOf(await getMapping(prisma, id)).config;
      if (config.kind !== "pull") throw new Error("the mapping is not a pull mapping");
      expectExactlyOne(await schedulesOf(id), id, config.intervalMinutes);
    }
  }, 120_000);

  it("a pause and a resume at once, repeated, leave a schedule exactly when the final status is active", async () => {
    const tableId = await seedWorkspace();
    const id = await createSync(tableId, 15);
    for (let round = 0; round < 20; round += 1) {
      await Promise.all([pauseMapping(prisma, id), resumeMapping(prisma, id)]);
      const status = dataOf(await getMapping(prisma, id)).status;
      const found = await schedulesOf(id);
      if (status === "active") expectExactlyOne(found, id, 15);
      else expect(found).toHaveLength(0);
    }
  }, 120_000);
});

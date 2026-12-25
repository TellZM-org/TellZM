/**
 * The Google Sheets sync processor (point 3 of spec 083): a job without a mappingId is an error, and a job whose
 * sync no longer exists removes the sync's schedule.
 *
 * The worker module creates a BullMQ worker when it loads. The test swaps that factory out, so no worker takes
 * jobs from the shared queue, and calls the exported processor directly.
 */
import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it, vi } from "vitest";
import { closeAllQueues, googleSheetsSyncQueue } from "../../lib/queues.js";
import { addRepeatableSync } from "../../services/google-sheets/queue.js";
import { processSyncJob } from "../google-sheets-sync.worker.js";

vi.mock("../../lib/worker-factory.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/worker-factory.js")>()),
  createWorker: () => ({}),
}));

function mappingIdOf(data: unknown): unknown {
  return typeof data === "object" && data !== null && "mappingId" in data ? data.mappingId : undefined;
}

async function schedulesFor(mappingId: string): Promise<string[]> {
  const schedulers = await googleSheetsSyncQueue.getJobSchedulers();
  return schedulers.filter((scheduler) => mappingIdOf(scheduler.template?.data) === mappingId).map((scheduler) => scheduler.key);
}

afterAll(async () => {
  await closeAllQueues();
});

describe("google-sheets-sync processor", () => {
  it("a job without a mappingId fails with a clear error", async () => {
    await expect(processSyncJob({ id: "job-without-data", data: {} })).rejects.toThrow(
      /job-without-data has no mappingId/,
    );
  });

  it("a job with an empty mappingId fails the same way", async () => {
    await expect(processSyncJob({ id: "job-empty", data: { mappingId: "" } })).rejects.toThrow(/has no mappingId/);
  });

  it("a job whose sync no longer exists removes that sync's schedule and ends", async () => {
    // A unique id: no mapping with it exists in the database, and no other test uses it.
    const mappingId = `gone-${randomUUID()}`;
    await addRepeatableSync(mappingId, 5);
    expect(await schedulesFor(mappingId)).toHaveLength(1);

    await expect(processSyncJob({ id: "job-gone", data: { mappingId } })).resolves.toBeUndefined();

    expect(await schedulesFor(mappingId)).toHaveLength(0);
  });
});

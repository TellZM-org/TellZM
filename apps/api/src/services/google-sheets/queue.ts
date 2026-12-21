/**
 * BullMQ helpers for the google-sheets-sync queue.
 *
 * Repeatable jobs are keyed on `mapping:<id>` so re-registration on server
 * restart or interval change is idempotent.
 */
import { googleSheetsSyncQueue } from "../../lib/queues.js";

function repeatJobKey(mappingId: string): string {
  return `mapping:${mappingId}`;
}

export async function addRepeatableSync(
  mappingId: string,
  intervalMinutes: number,
): Promise<void> {
  await googleSheetsSyncQueue.add(
    "sync",
    { mappingId },
    {
      repeat: { every: intervalMinutes * 60_000 },
      jobId: repeatJobKey(mappingId),
      removeOnComplete: 20,
      removeOnFail: 20,
    },
  );
}

export async function removeRepeatableSync(
  mappingId: string,
  intervalMinutes: number,
): Promise<void> {
  try {
    await googleSheetsSyncQueue.removeRepeatable("sync", {
      every: intervalMinutes * 60_000,
      jobId: repeatJobKey(mappingId),
    });
  } catch {
    // ignore — BullMQ may throw if the key isn't present
  }
}

export async function enqueueImmediateSync(mappingId: string): Promise<void> {
  await googleSheetsSyncQueue.add(
    "sync",
    { mappingId },
    {
      jobId: `immediate:${mappingId}:${Date.now()}`,
      removeOnComplete: 20,
      removeOnFail: 20,
      attempts: 3,
      backoff: { type: "exponential", delay: 5000 },
    },
  );
}

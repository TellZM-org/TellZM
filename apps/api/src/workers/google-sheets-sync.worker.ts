/**
 * BullMQ worker for Google Sheets sync jobs.
 *
 * One shared queue `google-sheets-sync` with concurrency configurable via
 * GOOGLE_SHEETS_WORKER_CONCURRENCY (default 10). Each job carries one mappingId.
 * Matches the `mcp-retention` / `base-gc` worker patterns.
 */
import { prisma } from "@axon/db";
import type { SyncRunDetails } from "@axon/shared-types";
import { createWorker } from "../lib/worker-factory.js";
import { runPull } from "../services/google-sheets/pull.service.js";
import { recordRefreshFailure } from "../services/google-sheets/client.js";
import { googleSheetsConfig } from "../services/google-sheets/config.js";
import { removeRepeatableSync } from "../services/google-sheets/queue.js";

/** The mappingId a job carries. A job without one is a fault, not a sync to skip. */
function mappingIdOf(job: { id?: string; data: unknown }): string {
  const data = job.data;
  if (
    typeof data === "object" &&
    data !== null &&
    "mappingId" in data &&
    typeof data.mappingId === "string" &&
    data.mappingId !== ""
  ) {
    return data.mappingId;
  }
  throw new Error(`google-sheets-sync job ${job.id ?? "without an id"} has no mappingId in its data`);
}

/** The processor of one job. Exported so a test can run it without a worker. */
export async function processSyncJob(job: { id?: string; data: unknown }): Promise<SyncRunDetails | undefined> {
  const mappingId = mappingIdOf(job);
  const mapping = await prisma.integrationMapping.findUnique({
    where: { id: mappingId },
    select: { id: true, direction: true, integrationId: true, status: true },
  });
  if (!mapping) {
    // The sync was deleted while its schedule was still stored: remove the schedule.
    await removeRepeatableSync(mappingId);
    // eslint-disable-next-line no-console
    console.warn(`[google-sheets-sync] mapping ${mappingId} not found; schedule removed`);
    return;
  }
  if (mapping.status === "paused" || mapping.status === "orphan") {
    return;
  }

  const started = new Date();
  let details: SyncRunDetails;
  try {
    if (mapping.direction === "INBOUND") {
      details = await runPull(prisma, mappingId);
    } else {
      // Push is implemented in US2
      details = {
        status: "error",
        direction: "push",
        startedAt: started.toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs: 0,
        rowsRead: 0,
        rowsUpserted: 0,
        rowsUnchanged: 0,
        rowsSkipped: 0,
        errorMessage: "Push sync not yet implemented",
      };
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    details = {
      status: "error",
      direction: mapping.direction === "INBOUND" ? "pull" : "push",
      startedAt: started.toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - started.getTime(),
      rowsRead: 0,
      rowsUpserted: 0,
      rowsUnchanged: 0,
      rowsSkipped: 0,
      errorMessage: message,
    };
  }

  // Handle auth_error — mark integration status + don't retry
  if (details.status === "auth_error") {
    await recordRefreshFailure(prisma, mapping.integrationId);
  }

  // Persist run log
  await prisma.integrationSyncLog.create({
    data: {
      integrationId: mapping.integrationId,
      mappingId: mapping.id,
      direction: mapping.direction,
      status: details.status,
      recordsIn: details.rowsRead,
      recordsOut: details.rowsUpserted,
      errors: details.errorMessage ? { message: details.errorMessage } : undefined,
      details: details as unknown as object,
      completedAt: new Date(details.finishedAt),
    },
  });

  // Update mapping status on auth_error
  if (details.status === "auth_error") {
    await prisma.integrationMapping.update({
      where: { id: mappingId },
      data: { status: "auth_error", lastSyncAt: new Date(), lastSyncStatus: details.status },
    });
  } else {
    await prisma.integrationMapping.update({
      where: { id: mappingId },
      data: { lastSyncAt: new Date(), lastSyncStatus: details.status },
    });
  }

  return details;
}

type SyncJobData = { mappingId: string };

const worker = createWorker<SyncJobData>("google-sheets-sync", processSyncJob, {
  concurrency: googleSheetsConfig.workerConcurrency,
});

export default worker;

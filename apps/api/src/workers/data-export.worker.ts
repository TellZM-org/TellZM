import { prisma } from "@axon/db";
import { dataExportQueue } from "../lib/queues.js";
import { createWorker } from "../lib/worker-factory.js";
import { fireAndForget } from "../lib/fire-and-forget.js";
import { processDataExportJob, expireStaleExports } from "../services/account/data-export.service.js";

/**
 * Data export worker (spec 078 T130, research R31).
 *
 * Two job kinds on the same "data-export" queue:
 *   - "data-export": one per DataExportJob row — builds the archive by
 *     streaming it into the object store (the service owns the logic).
 *   - "expire-sweep": a repeatable daily job that deletes archives past
 *     their 7-day expiresAt (DONE → EXPIRED) and fails RUNNING jobs stuck
 *     for over a day, so a dead worker cannot lock a target forever.
 */
const worker = createWorker(
  "data-export",
  async (job) => {
    if (job.name === "expire-sweep") {
      return expireStaleExports(prisma);
    }
    const { jobId } = job.data as { jobId: string };
    await processDataExportJob(prisma, jobId);
    return { jobId };
  },
  { concurrency: 2 },
);

// Schedule the daily expiry sweep. BullMQ dedupes via `jobId`, so running
// this on every process restart is safe (same pattern as mcp-retention).
// The detached promise goes through fireAndForget (T103).
fireAndForget(
  dataExportQueue.add(
    "expire-sweep",
    { kind: "expire-sweep" },
    {
      jobId: "data-export-expire-sweep",
      repeat: { every: 24 * 60 * 60 * 1000 },
      removeOnComplete: 100,
      removeOnFail: 100,
    },
  ),
  "data-export.schedule-expire-sweep",
);

export default worker;

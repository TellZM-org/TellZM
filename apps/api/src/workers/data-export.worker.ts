import { prisma } from "@axon/db";
import { createWorker } from "../lib/worker-factory.js";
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

// The schedule stands in lib/schedules.ts.

export default worker;

import { prisma } from "@axon/db";
import { createWorker } from "../lib/worker-factory.js";
import type { SnapshotJobData } from "../services/reports/snapshots/queue.js";
import { runReportJob, runSnapshotTick } from "../services/reports/snapshots/tick.service.js";

// Saves the figures of reports (spec 084). The tick stands in lib/schedules.ts; it gives each due report a job of its
// own, so that one failure does not stop the others.
export const worker = createWorker<SnapshotJobData>(
  "report-snapshots",
  async (job) => {
    if (job.data.kind === "report") await runReportJob(prisma, job.data.reportId);
    else await runSnapshotTick(prisma);
  },
  { concurrency: 4 },
);

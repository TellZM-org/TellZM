import { Queue } from "bullmq";
import { prisma } from "@axon/db";
import { createWorker, registerForShutdown } from "../lib/worker-factory.js";
import { fireAndForget } from "../lib/fire-and-forget.js";
import { redisConnection } from "../lib/queues.js";
import { createSnapshot } from "../services/reports/snapshot.service.js";

const REPEAT_EVERY_MS = 60 * 60 * 1000; // check every hour

const queue = new Queue("report-snapshots", { connection: redisConnection });

const worker = createWorker(
  "report-snapshots",
  async () => {
    const now = new Date();
    const schedules = await prisma.reportSchedule.findMany({
      where: { enabled: true, nextRunAt: { lte: now } },
      take: 50,
    });

    for (const schedule of schedules) {
      try {
        await createSnapshot(prisma, schedule.reportId);
        const intervalMs = schedule.frequency === "weekly" ? 7 * 86400000 : 86400000;
        await prisma.reportSchedule.update({
          where: { id: schedule.id },
          data: { lastRunAt: now, nextRunAt: new Date(now.getTime() + intervalMs) },
        });
      } catch (err) {
        console.error(`[snapshot-worker] Failed for report ${schedule.reportId}:`, err);
      }
    }
  },
  { concurrency: 1 },
);

// The report-snapshots queue is worker-local (not one of lib/queues.ts), so
// its close is registered here (T101 — the factory only covers queues that
// live in lib/queues.ts).
registerForShutdown(() => queue.close());

fireAndForget(queue.upsertJobScheduler("report-snapshot-scheduler", { every: REPEAT_EVERY_MS }), "snapshot-worker:register-scheduler");

export { worker, queue };

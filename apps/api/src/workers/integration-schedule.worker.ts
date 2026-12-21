/**
 * Periodic scheduler for integrations. Ticks every 5 minutes; enqueues an
 * `integration-sync` job for each active integration whose configured
 * frequency has elapsed since `lastSyncAt`.
 *
 * Frequency is stored as `config.syncFrequency`:
 *   "manual"   → never auto-runs (default)
 *   "15min"    → every 15 minutes
 *   "hourly"   → every 60 minutes
 *   "6h"       → every 6 hours
 *   "daily"    → every 24 hours
 */
import { prisma } from "@axon/db";
import { integrationScheduleQueue, integrationSyncQueue } from "../lib/queues.js";
import { createWorker } from "../lib/worker-factory.js";

// Tick every 30s so the smallest 1-minute frequency stays accurate.
const TICK_EVERY_MS = 30 * 1000;

type Frequency = "manual" | "1min" | "15min" | "hourly" | "6h" | "daily";

const FREQUENCY_MS: Record<Exclude<Frequency, "manual">, number> = {
  "1min": 60 * 1000,
  "15min": 15 * 60 * 1000,
  hourly: 60 * 60 * 1000,
  "6h": 6 * 60 * 60 * 1000,
  daily: 24 * 60 * 60 * 1000,
};

function parseFrequency(raw: unknown): Frequency {
  if (typeof raw !== "string") return "manual";
  if (raw === "manual" || raw === "1min" || raw === "15min" || raw === "hourly" || raw === "6h" || raw === "daily") return raw;
  return "manual";
}

const worker = createWorker(
  "integration-schedule",
  async (job) => {
    const integrations = await prisma.integration.findMany({
      where: { isActive: true, archivedAt: null },
      select: { id: true, workspaceId: true, config: true, lastSyncAt: true, createdById: true },
    });

    const now = Date.now();
    let queued = 0;

    for (const ig of integrations) {
      const cfg = (ig.config ?? {}) as Record<string, unknown>;
      const freq = parseFrequency(cfg["syncFrequency"]);
      if (freq === "manual") continue;

      const interval = FREQUENCY_MS[freq];
      const lastTs = ig.lastSyncAt?.getTime() ?? 0;
      if (now - lastTs < interval) continue;

      // Enqueue with a deduplicated job id so multiple ticks within a window
      // don't pile up jobs for the same integration.
      const slot = Math.floor(now / interval);
      const jobId = `auto-sync:${ig.id}:${slot}`;
      try {
        await integrationSyncQueue.add(
          "integration-sync",
          { integrationId: ig.id, triggeredBy: ig.createdById },
          { jobId, removeOnComplete: { count: 200 }, removeOnFail: { count: 100 } },
        );
        queued += 1;
      } catch (err) {
        // eslint-disable-next-line no-console
        console.warn(`[integration-schedule] failed to enqueue ${ig.id}:`, err instanceof Error ? err.message : err);
      }
    }

    // eslint-disable-next-line no-console
    console.log(`[integration-schedule] tick=${job.id ?? "?"} scanned=${integrations.length} queued=${queued}`);
    return { scanned: integrations.length, queued };
  },
);

// Failure reporting (job name, id, attempt) lives in the worker factory (T101).

void (async () => {
  try {
    await integrationScheduleQueue.add(
      "integration-schedule-tick",
      { kind: "tick" },
      {
        jobId: "integration-schedule-tick",
        repeat: { every: TICK_EVERY_MS },
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    );
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[integration-schedule] failed to schedule repeatable tick:", e);
  }
})();

export default worker;

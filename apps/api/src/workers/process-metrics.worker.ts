import { prisma } from "@axon/db";
import { processMetricsQueue } from "../lib/queues.js";
import { createWorker } from "../lib/worker-factory.js";

/**
 * Daily worker that rolls up Process Management metrics into
 * `ProcessMetricSnapshot` rows. One row per (process template, day).
 *
 * The Improvement Dashboard reads its trend lines from these snapshots; the
 * "today" data point is computed live by the dashboard service so the UI
 * never lags by a day. See `specs/031-process-management/research.md`
 * §"Decision 4: Metric aggregation strategy".
 */


const REPEAT_EVERY_MS = 24 * 60 * 60 * 1000; // 24h

function startOfUTCDay(d: Date): Date {
  const x = new Date(d);
  x.setUTCHours(0, 0, 0, 0);
  return x;
}

async function rollupForTemplate(templateId: string, day: Date) {
  const template = await prisma.processTemplate.findUnique({
    where: { id: templateId },
    select: { id: true, projectId: true, slaHours: true },
  });
  if (!template) return;

  const dayStart = startOfUTCDay(day);
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

  // Project IDs that count toward this template's instances
  const clones = await prisma.project.findMany({
    where: { processTemplateId: template.id },
    select: { id: true },
  });
  const projectIds = [template.projectId, ...clones.map((c) => c.id)];

  const [instancesCreated, completedInDay, errorsLogged, reworkCount] = await Promise.all([
    prisma.project.count({
      where: { id: { in: projectIds }, createdAt: { gte: dayStart, lt: dayEnd } },
    }),
    prisma.project.findMany({
      where: { id: { in: projectIds }, processCompletedAt: { gte: dayStart, lt: dayEnd } },
      select: { createdAt: true, processCompletedAt: true },
    }),
    prisma.processErrorLog.count({
      where: { processTemplateId: template.id, createdAt: { gte: dayStart, lt: dayEnd } },
    }),
    prisma.task.count({
      where: { projectId: { in: projectIds }, reopenedAt: { gte: dayStart, lt: dayEnd } },
    }),
  ]);

  let avgCycleTimeSec: number | null = null;
  let slaCompliancePct: number | null = null;
  if (completedInDay.length > 0) {
    const slaSeconds = template.slaHours * 3600;
    let totalCycleSec = 0;
    let compliant = 0;
    for (const p of completedInDay) {
      const cycle = (p.processCompletedAt!.getTime() - p.createdAt.getTime()) / 1000;
      totalCycleSec += cycle;
      if (cycle <= slaSeconds) compliant += 1;
    }
    avgCycleTimeSec = Math.round(totalCycleSec / completedInDay.length);
    slaCompliancePct = Math.round((compliant / completedInDay.length) * 100);
  }

  await prisma.processMetricSnapshot.upsert({
    where: { processTemplateId_date: { processTemplateId: template.id, date: dayStart } },
    create: {
      processTemplateId: template.id,
      date: dayStart,
      instancesCreated,
      instancesCompleted: completedInDay.length,
      errorsLogged,
      reworkCount,
      avgCycleTimeSec,
      slaCompliancePct,
    },
    update: {
      instancesCreated,
      instancesCompleted: completedInDay.length,
      errorsLogged,
      reworkCount,
      avgCycleTimeSec,
      slaCompliancePct,
    },
  });
}

const worker = createWorker(
  "process-metrics",
  async (job) => {
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const templates = await prisma.processTemplate.findMany({
      where: { archivedAt: null },
      select: { id: true },
    });

    for (const t of templates) {
      try {
        // Roll up yesterday's complete window. Today is computed live by the
        // dashboard service so we don't need to write a partial-day snapshot.
        await rollupForTemplate(t.id, yesterday);
      } catch (err) {
        // eslint-disable-next-line no-console
        console.error(`[process-metrics] template=${t.id} failed:`, err);
      }
    }

    // eslint-disable-next-line no-console
    console.log(`[process-metrics] job=${job.id} rolled up ${templates.length} templates`);
    return { templates: templates.length };
  },
);

// Failure reporting (job name, id, attempt) lives in the worker factory (T101).

void (async () => {
  try {
    await processMetricsQueue.add(
      "process-metrics-daily",
      { kind: "daily-rollup" },
      {
        jobId: "process-metrics-daily",
        repeat: { every: REPEAT_EVERY_MS },
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    );
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[process-metrics] failed to schedule repeatable job:", e);
  }
})();

export default worker;

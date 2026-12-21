import { prisma } from "@axon/db";
import type { PrismaClient } from "@prisma/client";
import type { PageSchedule } from "@prisma/client";
import { pageScheduleQueue } from "../lib/queues.js";
import { createWorker } from "../lib/worker-factory.js";
import { triggerSchedule } from "../services/page/page-schedule.service.js";
import { isServiceError, isPlanError } from "../lib/service-result.js";
import { checkCapabilityRunPause, notifyAutomationPausedOnce } from "../edition/entitlements.js";
import { notifyLimitRefusalFromError } from "../services/automation-limit-notice.service.js";
import { resolveRefusalRecipients } from "../services/notification-recipients.service.js";

const CHECK_INTERVAL_MS = 60 * 1000;

/**
 * The tick pages through ALL due schedules in batches of this size (finding
 * 2: under a `take` cap, schedules skipped with plan_paused keep
 * lastRunAt = null and were re-selected forever, starving every other
 * company's schedules).
 */
const SCHEDULE_BATCH_SIZE = 50;

export type ScheduleRunOutcome =
  | { outcome: "plan_paused" }
  | { outcome: "plan_refused"; message: string }
  | { outcome: "failed"; message: string }
  | { outcome: "ran" };

/**
 * One schedule run (spec 078 T167): the worker's loop body, extracted so the
 * pause behaviour is directly testable. On a plan without the
 * pageAutomations capability the run is SKIPPED in enforce mode: the schedule
 * keeps its definition, stays active, and no failure is counted — the next
 * tick simply tries again, and nothing is disabled in the database.
 *
 * A refusal from a NUMERIC limit (finding 4 — e.g. PLAN_LIMIT_EXCEEDED from
 * the page limit inside instantiateTemplate) is treated the same way: no
 * failure counted, the schedule stays active, and the creator gets the
 * once-a-day limit notice.
 */
export async function processSchedule(
  prisma: PrismaClient,
  schedule: PageSchedule,
): Promise<ScheduleRunOutcome> {
  // Spec 078 T167 — the run-time pause (report mode never pauses).
  const pause = await checkCapabilityRunPause(prisma, schedule.workspaceId, "pageAutomations");
  if (pause.paused) {
    console.info(`[page-schedule] Schedule ${schedule.id} skipped: ${pause.reason}`);
    await notifyAutomationPausedOnce(prisma, (
      await prisma.workspace.findUniqueOrThrow({
        where: { id: schedule.workspaceId },
        select: { companyId: true },
      })
    ).companyId);
    return { outcome: "plan_paused" };
  }

  try {
    // System run: the schedule belongs to the workspace, so it keeps
    // firing even when its creator has been deactivated, removed or
    // demoted — instantiateTemplate skips only the caller-standing checks.
    const result = await triggerSchedule(prisma, schedule.id, schedule.createdById, { system: true });
    if (isServiceError(result)) {
      if (isPlanError(result)) {
        // Numeric plan limit — like a pause, not a failure (finding 4).
        console.info(`[page-schedule] Schedule ${schedule.id} refused by plan: ${result.message}`);
        const { companyId } = await prisma.workspace.findUniqueOrThrow({
          where: { id: schedule.workspaceId },
          select: { companyId: true },
        });
        const recipients = await resolveRefusalRecipients(prisma, schedule.workspaceId, schedule.createdById);
        if (recipients.length > 0) {
          await notifyLimitRefusalFromError(prisma, {
            ownerUserIds: recipients,
            companyId,
            automationKind: "page_schedule",
            automationId: schedule.id,
            automationName: schedule.name,
            error: result,
          });
        }
        return { outcome: "plan_refused", message: result.message };
      }
      console.error(`[page-schedule] Schedule ${schedule.id} failed:`, result.message);
      return { outcome: "failed", message: result.message };
    }
    return { outcome: "ran" };
  } catch (err) {
    console.error(`[page-schedule] Schedule ${schedule.id} error:`, err);
    return { outcome: "failed", message: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * One tick: pages through ALL due schedules (id asc, batches of
 * SCHEDULE_BATCH_SIZE) so a block of plan-paused never-run schedules cannot
 * starve anyone else's (finding 2). Exported for tests.
 */
export async function runScheduleTick(client: PrismaClient): Promise<void> {
  const now = new Date();
  let lastSeenId: string | null = null;
  for (;;) {
    const dueSchedules: PageSchedule[] = await client.pageSchedule.findMany({
      where: {
        isActive: true,
        ...(lastSeenId !== null ? { id: { gt: lastSeenId } } : {}),
        OR: [
          { nextRunAt: { lte: now } },
          { nextRunAt: null, lastRunAt: null },
        ],
      },
      orderBy: { id: "asc" },
      take: SCHEDULE_BATCH_SIZE,
    });
    if (dueSchedules.length === 0) break;

    for (const schedule of dueSchedules) {
      const res = await processSchedule(client, schedule);
      if (res.outcome === "failed") {
        await handleFailure(client, schedule.id, schedule.consecutiveFailures + 1);
      }
      // plan_paused / plan_refused: definition kept, not a failure —
      // nothing written (no nextRunAt / lastRunAt, no failure counted).
    }

    lastSeenId = dueSchedules[dueSchedules.length - 1]!.id;
    if (dueSchedules.length < SCHEDULE_BATCH_SIZE) break;
  }
}

const worker = createWorker(
  "page-schedule",
  async () => {
    await runScheduleTick(prisma);
  },
);

async function handleFailure(client: PrismaClient, scheduleId: string, failures: number) {
  if (failures >= 3) {
    await client.pageSchedule.update({
      where: { id: scheduleId },
      data: { isActive: false, consecutiveFailures: failures },
    });
    const schedule = await client.pageSchedule.findUnique({ where: { id: scheduleId } });
    if (schedule) {
      await client.notification.create({
        data: {
          userId: schedule.createdById,
          type: "schedule_error",
          title: `Schedule "${schedule.name}" paused`,
          body: `Paused after ${failures} consecutive failures`,
          data: { scheduleId },
        },
      });
    }
  } else {
    await client.pageSchedule.update({
      where: { id: scheduleId },
      data: { consecutiveFailures: failures },
    });
  }
}

pageScheduleQueue.add("check-schedules", {}, { repeat: { every: CHECK_INTERVAL_MS } });

// Worker-level error reporting lives in the worker factory (T101).

export default worker;

import { prisma } from "@axon/db";
import type { PrismaClient } from "@prisma/client";
import type { PageSchedule } from "@prisma/client";
import { createWorker } from "../lib/worker-factory.js";
import { makerIsHere, nextRunOf, triggerSchedule } from "../services/page/page-schedule.service.js";
import { isServiceError, isPlanError } from "../lib/service-result.js";
import { checkCapabilityRunPause, notifyAutomationPausedOnce } from "../edition/entitlements.js";
import { notifyLimitRefusalFromError } from "../services/automation-limit-notice.service.js";
import { resolveRefusalRecipients } from "../services/notification-recipients.service.js";
import { createNotification } from "../services/notification.service.js";
import { administratorWhere } from "../services/administrators.js";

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
  | { outcome: "maker_left" }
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
 *
 * The page is made with the rights of the person who made the schedule. When
 * they left the workspace or became a guest, the schedule stops and an owner or
 * an admin can take it over (spec 088).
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
    if (!(await makerIsHere(prisma, schedule))) {
      await stopWithoutMaker(prisma, schedule);
      return { outcome: "maker_left" };
    }
    const result = await triggerSchedule(prisma, schedule.id, schedule.createdById);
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

/** The notice goes out once: a schedule that is off is not looked at again. */
async function stopWithoutMaker(prisma: PrismaClient, { id, workspaceId, name }: PageSchedule): Promise<void> {
  await prisma.pageSchedule.update({ where: { id }, data: { isActive: false } });
  const administrators = await prisma.workspaceMember.findMany({ where: administratorWhere(workspaceId), select: { userId: true } });
  await createNotification(prisma, {
    userIds: administrators.map(({ userId }) => userId),
    type: "scheduled_page",
    title: `Schedule "${name}" stopped`,
    body: "The person who made it has left. An owner or an admin can take it over.",
    data: { scheduleId: id },
    about: { workspaceId },
  });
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
        workspace: { deletedAt: null },
        ...(lastSeenId !== null ? { id: { gt: lastSeenId } } : {}),
        // Without a planned time: from before the times were planned.
        OR: [{ nextRunAt: { lte: now } }, { nextRunAt: null }],
      },
      orderBy: { id: "asc" },
      take: SCHEDULE_BATCH_SIZE,
    });
    if (dueSchedules.length === 0) break;

    for (const schedule of dueSchedules) {
      const planned = { id: schedule.id, isActive: true, nextRunAt: schedule.nextRunAt };
      const nextRunAt = nextRunOf(schedule.cronExpression, schedule.timezone, now);
      if (nextRunAt === null) {
        await pauseSchedule(client, schedule, "Its plan has no next time, or runs more than once an hour");
        continue;
      }
      // Planned before the run: neither a second worker nor a restart in the middle makes a second page.
      const taken = await client.pageSchedule.updateMany({ where: planned, data: { nextRunAt } });
      if (taken.count === 0 || schedule.nextRunAt === null) continue;

      const res = await processSchedule(client, schedule);
      if (res.outcome === "failed") {
        await handleFailure(client, schedule, schedule.consecutiveFailures + 1);
      } else if (res.outcome === "plan_paused" || res.outcome === "plan_refused") {
        // Definition kept, not a failure, still due: it runs as soon as the plan allows it.
        await client.pageSchedule.updateMany({ where: { ...planned, nextRunAt }, data: { nextRunAt: schedule.nextRunAt } });
      }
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

async function handleFailure(client: PrismaClient, schedule: PageSchedule, failures: number) {
  await client.pageSchedule.update({ where: { id: schedule.id }, data: { consecutiveFailures: failures } });
  if (failures >= 3) await pauseSchedule(client, schedule, `Paused after ${failures} consecutive failures`);
}

async function pauseSchedule(client: PrismaClient, schedule: PageSchedule, reason: string) {
  await client.pageSchedule.update({ where: { id: schedule.id }, data: { isActive: false } });
  await createNotification(client, {
    userIds: [schedule.createdById],
    type: "schedule_error",
    title: `Schedule "${schedule.name}" paused`,
    body: reason,
    data: { scheduleId: schedule.id },
    about: { workspaceId: schedule.workspaceId },
  });
}

// The schedule stands in lib/schedules.ts.
// Worker-level error reporting lives in the worker factory (T101).

export default worker;

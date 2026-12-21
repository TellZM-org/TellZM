import { prisma } from "@axon/db";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { RecurFrequency } from "@axon/shared-types";
import {
  computeNextRunAt,
  scheduleNextRun,
} from "../lib/recurring-scheduler.js";
import { createWorker } from "../lib/worker-factory.js";
import { checkCapabilityRunPause, notifyAutomationPausedOnce } from "../edition/entitlements.js";
import { insertTaskRow } from "../services/task.service.js";
import { publishTaskChange } from "../services/task-events.js";

type RecurringTaskJobData = {
  recurringRuleId: string;
};

export type RecurringRuleRunResult =
  | { skipped: true; reason: string; planPaused?: boolean }
  | { clonedTaskId: string; occurrenceCount: number; nextRunAt?: string; final?: boolean };

/**
 * One recurring-rule run (spec 078 T167): the worker's job body, extracted so
 * the pause behaviour is directly testable. When the company's plan lacks the
 * recurringTasks capability (enforce mode), the run is SKIPPED — the
 * definition is kept, nothing is disabled — and the cadence still advances so
 * a later upgrade resumes the schedule.
 */
export async function runRecurringRuleJob(
  prisma: PrismaClient,
  recurringRuleId: string,
): Promise<RecurringRuleRunResult> {
  // 1. Load the recurring rule
  const rule = await prisma.recurringRule.findUnique({
    where: { id: recurringRuleId },
  });

  if (!rule) {
    console.warn(
      `[recurring-task-worker] Rule ${recurringRuleId} not found, skipping`,
    );
    return { skipped: true, reason: "Rule not found" };
  }

  // 2. Find source task linked to this rule
  const sourceTask = await prisma.task.findFirst({
    where: { recurringRuleId: rule.id },
    include: {
      checklistItems: true,
    },
  });

  if (!sourceTask) {
    console.warn(
      `[recurring-task-worker] No source task found for rule ${rule.id}, skipping`,
    );
    return { skipped: true, reason: "No source task" };
  }

  // 3. Check if max occurrences reached (BEFORE the plan-pause block,
  // finding 11: an already finished rule must not keep rescheduling forever
  // — and keep triggering the pause notice — while paused).
  if (
    rule.maxOccurrences !== null &&
    rule.occurrenceCount >= rule.maxOccurrences
  ) {
    console.log(
      `[recurring-task-worker] Rule ${rule.id} reached max occurrences (${rule.maxOccurrences}), skipping`,
    );
    return { skipped: true, reason: "Max occurrences reached" };
  }

  // 4. Check if end date has passed (same ordering reason as above).
  if (rule.endDate && new Date() > rule.endDate) {
    console.log(
      `[recurring-task-worker] Rule ${rule.id} past end date, skipping`,
    );
    return { skipped: true, reason: "Past end date" };
  }

  // 5. Spec 078 T167 — the run-time pause: on a plan without the
  // recurringTasks capability the run stops here. The rule keeps its
  // definition and its cadence (nextRunAt advances; no occurrence counted,
  // no task cloned), and the owner gets the once-per-pause-period notice.
  // A next run that would fall after endDate is not scheduled (finding 11).
  const workspace = await prisma.workspace.findUnique({
    where: { id: sourceTask.workspaceId },
    select: { companyId: true },
  });
  if (workspace) {
    const pause = await checkCapabilityRunPause(prisma, sourceTask.workspaceId, "recurringTasks");
    if (pause.paused) {
      const nextRunAt = computeNextRunAt(
        rule.frequency as RecurFrequency,
        rule.interval,
        rule.daysOfWeek.length > 0 ? rule.daysOfWeek : undefined,
        rule.dayOfMonth,
        rule.nextRunAt,
      );
      if (rule.endDate === null || nextRunAt <= rule.endDate) {
        await prisma.recurringRule.update({
          where: { id: rule.id },
          data: { nextRunAt },
        });
        await scheduleNextRun(rule.id, nextRunAt);
      }
      await notifyAutomationPausedOnce(prisma, workspace.companyId);
      return { skipped: true, reason: pause.reason, planPaused: true };
    }
  }

  // 6. Clone the task, with its checklist items in the same insert, so the
  // published task:created carries them. The clone is the source's creator's
  // work: that user is the actor, as the rule was created by them.
  const cloned = await insertTaskRow(
    prisma,
    {
      projectId: sourceTask.projectId,
      workspaceId: sourceTask.workspaceId,
      sectionId: sourceTask.sectionId,
      title: sourceTask.title,
      description: sourceTask.description as Prisma.InputJsonValue,
      status: "todo",
      priority: sourceTask.priority,
      assigneeId: sourceTask.assigneeId,
      creatorId: sourceTask.creatorId,
      sortOrder: 0,
      globalSortOrder: 0,
      estimateMinutes: sourceTask.estimateMinutes,
      metadata: sourceTask.metadata as Prisma.InputJsonValue,
      templateTaskId: sourceTask.templateTaskId,
      // 7. Clone checklist items (an empty list creates nothing)
      checklistItems: {
        create: sourceTask.checklistItems.map((item) => ({
          title: item.title,
          isCompleted: false,
          completedAt: null,
          sortOrder: item.sortOrder,
          isRecurring: item.isRecurring,
          dueDate: item.dueDate,
          assigneeId: item.assigneeId,
        })),
      },
    },
    sourceTask.creatorId,
  );
  const clonedTask = cloned.task;
  await publishTaskChange(prisma, cloned);

  // 8. Increment occurrence count
  const newOccurrenceCount = rule.occurrenceCount + 1;

  // 9. Compute next run
  const nextRunAt = computeNextRunAt(
    rule.frequency as RecurFrequency,
    rule.interval,
    rule.daysOfWeek.length > 0 ? rule.daysOfWeek : undefined,
    rule.dayOfMonth,
    rule.nextRunAt,
  );

  // 10. Check if we should schedule another run
  const maxReached =
    rule.maxOccurrences !== null &&
    newOccurrenceCount >= rule.maxOccurrences;
  const pastEndDate = rule.endDate !== null && nextRunAt > rule.endDate;

  if (maxReached || pastEndDate) {
    // Update count but don't reschedule
    await prisma.recurringRule.update({
      where: { id: rule.id },
      data: {
        occurrenceCount: newOccurrenceCount,
      },
    });

    console.log(
      `[recurring-task-worker] Rule ${rule.id} completed final occurrence`,
    );
    return {
      clonedTaskId: clonedTask.id,
      occurrenceCount: newOccurrenceCount,
      final: true,
    };
  }

  // 11. Update rule and schedule next run
  await prisma.recurringRule.update({
    where: { id: rule.id },
    data: {
      occurrenceCount: newOccurrenceCount,
      nextRunAt,
    },
  });

  await scheduleNextRun(rule.id, nextRunAt);

  console.log(
    `[recurring-task-worker] Created task ${clonedTask.id} from rule ${rule.id}, next run at ${nextRunAt.toISOString()}`,
  );

  return {
    clonedTaskId: clonedTask.id,
    occurrenceCount: newOccurrenceCount,
    nextRunAt: nextRunAt.toISOString(),
  };
}

const worker = createWorker(
  "recurring-tasks",
  async (job) => {
    const data = job.data as RecurringTaskJobData;
    return runRecurringRuleJob(prisma, data.recurringRuleId);
  },
  {
    concurrency: 3,
    removeOnComplete: { count: 500 },
    removeOnFail: { count: 200 },
  },
);

// Failure reporting (job name, id, attempt) lives in the worker factory (T101).

worker.on("completed", (job) => {
  console.log(
    `[recurring-task-worker] Job ${job.id ?? "unknown"} completed`,
  );
});

export { worker as recurringTaskWorker };

import type { Prisma, PrismaClient } from "@prisma/client";
import type { ReportScheduleFrequency } from "@axon/shared-types";
import { checkCapabilityRunPause, notifyAutomationPausedOnce } from "../../../edition/entitlements.js";
import { reportSnapshotsQueue } from "../../../lib/queues.js";
import { reportError } from "../../../lib/instrument.js";
import { createNotification } from "../../notification.service.js";
import { decideDue, nextRun } from "./due.js";
import { checkRunAs } from "./person.js";
import { SNAPSHOT_JOB_OPTIONS, snapshotJobId } from "./queue.js";
import { saveSnapshot, unchanged } from "./save.service.js";
import { publishReportUpdated } from "./socket-emit.js";

// The repeating part of saving (spec 084, contracts/saving.md).

const PAGE_SIZE = 200;
const MISSED_BEFORE_NOTICE = 3;

const SCHEDULE_INCLUDE = {
  report: {
    select: {
      name: true,
      workspaceId: true,
      createdById: true,
      deletedAt: true,
      workspace: { select: { slug: true, companyId: true, deletedAt: true } },
    },
  },
} satisfies Prisma.ReportScheduleInclude;

type DueSchedule = Prisma.ReportScheduleGetPayload<{ include: typeof SCHEDULE_INCLUDE }>;

/** Finds every report that is due and gives each its own job. Returns how many. */
export async function runSnapshotTick(db: PrismaClient, now: Date = new Date()): Promise<number> {
  const pausedByPlan = new Map<string, boolean>();
  let queued = 0;
  let after: string | undefined;

  for (;;) {
    const page: DueSchedule[] = await db.reportSchedule.findMany({
      where: { enabled: true, nextRunAt: { lte: now }, ...(after ? { id: { gt: after } } : {}) },
      include: SCHEDULE_INCLUDE,
      orderBy: { id: "asc" },
      take: PAGE_SIZE,
    });
    const due: string[] = [];
    for (const schedule of page) {
      try {
        if (await prepare(db, schedule, now, pausedByPlan)) due.push(schedule.reportId);
      } catch (err) {
        reportError(err, { tags: { area: "report-snapshots" }, extra: { reportId: schedule.reportId } });
      }
    }
    if (due.length > 0) {
      await reportSnapshotsQueue.addBulk(
        due.map((reportId) => ({
          name: "report",
          data: { kind: "report" as const, reportId },
          opts: { ...SNAPSHOT_JOB_OPTIONS, jobId: snapshotJobId(reportId, now) },
        })),
      );
      queued += due.length;
    }
    if (page.length < PAGE_SIZE) return queued;
    after = page.at(-1)!.id;
  }
}

/** Moves the planned time on where nothing is to be saved. True when the report is to be saved now. */
async function prepare(db: PrismaClient, schedule: DueSchedule, now: Date, pausedByPlan: Map<string, boolean>): Promise<boolean> {
  const { report, reportId } = schedule;
  const frequency = schedule.frequency as ReportScheduleFrequency;

  // While a report is deleted or the plan has no saving, its days are not missed: nobody expects them.
  const deleted = report.deletedAt !== null || report.workspace.deletedAt !== null;
  if (deleted || (await planPauses(db, report.workspaceId, report.workspace.companyId, pausedByPlan))) {
    await moveOn(db, schedule, nextRun(frequency, schedule.timezone, now));
    return false;
  }

  const decision = decideDue(frequency, schedule.timezone, schedule.nextRunAt, now);
  if (decision.missed > 0) await countMissed(db, schedule, decision.missed, decision.nextRunAt);
  return decision.day !== null;
}

async function planPauses(db: PrismaClient, workspaceId: string, companyId: string, known: Map<string, boolean>): Promise<boolean> {
  const before = known.get(workspaceId);
  if (before !== undefined) return before;
  const { paused } = await checkCapabilityRunPause(db, workspaceId, "pageAutomations");
  known.set(workspaceId, paused);
  if (paused) await notifyAutomationPausedOnce(db, companyId);
  return paused;
}

/** Only when nobody has changed the schedule in the meantime. */
async function moveOn(db: PrismaClient, schedule: DueSchedule, nextRunAt: Date): Promise<boolean> {
  const { count } = await db.reportSchedule.updateMany({ where: unchanged(schedule), data: { nextRunAt } });
  return count > 0;
}

async function countMissed(db: PrismaClient, schedule: DueSchedule, missed: number, nextRunAt: Date): Promise<void> {
  const { count } = await db.reportSchedule.updateMany({
    where: unchanged(schedule),
    data: { nextRunAt, missedInRow: { increment: missed } },
  });
  if (count === 0) return;
  publishReportUpdated(schedule.report.workspaceId, schedule.reportId);
  if (schedule.missedInRow + missed < MISSED_BEFORE_NOTICE || schedule.missNoticeAt) return;

  const claimed = await db.reportSchedule.updateMany({
    where: { id: schedule.id, missNoticeAt: null },
    data: { missNoticeAt: new Date() },
  });
  if (claimed.count === 0) return;
  const { report, reportId } = schedule;
  for (const userId of new Set([schedule.runAsUserId, report.createdById])) {
    if (!userId || (await checkRunAs(db, report, userId)) !== "ok") continue;
    await createNotification(db, {
      userIds: [userId],
      type: "report_history_missed",
      title: `The history of "${report.name}" has gaps`,
      body: "No figures could be saved on the last three planned days. Open the report to check its tiles.",
      data: { reportId, workspaceId: report.workspaceId, workspaceSlug: report.workspace.slug },
      about: { workspaceId: report.workspaceId },
    });
  }
}

/** Saves one report if its planned day is still running. Throws when the job is to be tried again. */
export async function runReportJob(db: PrismaClient, reportId: string, now: Date = new Date()): Promise<void> {
  const schedule = await db.reportSchedule.findUnique({ where: { reportId }, include: SCHEDULE_INCLUDE });
  if (!schedule?.enabled || schedule.report.deletedAt || schedule.report.workspace.deletedAt) return;

  const frequency = schedule.frequency as ReportScheduleFrequency;
  const { day } = decideDue(frequency, schedule.timezone, schedule.nextRunAt, now);
  if (day === null) return;

  const { report } = schedule;
  const person = await checkRunAs(db, report, schedule.runAsUserId);
  if (person !== "ok" || !schedule.runAsUserId) {
    // Not when somebody turned it on again in this moment.
    await db.reportSchedule.updateMany({
      where: { id: schedule.id, runAsUserId: schedule.runAsUserId },
      data: { enabled: false, pausedReason: person },
    });
    publishReportUpdated(report.workspaceId, reportId);
    return;
  }

  const nextRunAt = nextRun(frequency, schedule.timezone, now);
  const outcome = await saveSnapshot(db, {
    reportId,
    workspaceId: report.workspaceId,
    day,
    timeZone: schedule.timezone,
    runAsUserId: schedule.runAsUserId,
    replace: false,
    frequency,
    planned: { schedule, nextRunAt },
  });
  if (outcome !== "saved" && (await moveOn(db, schedule, nextRunAt))) publishReportUpdated(report.workspaceId, reportId);
}

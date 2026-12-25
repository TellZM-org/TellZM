import type { PrismaClient } from "@prisma/client";
import { REPORT_SNAPSHOT_YEARS, workflowV2 } from "@axon/shared-types";
import type {
  PutReportScheduleInput,
  ReportScheduleFrequency,
  ReportSchedulePauseReason,
  ReportScheduleState,
} from "@axon/shared-types";
import type { DetailedResult, ServiceResult } from "../../../lib/service-result.js";
import { assertCapability, checkCapabilityRunPause } from "../../../edition/entitlements.js";
import { replan } from "./due.js";
import { namesOf } from "./people.js";
import { enqueueReport } from "./queue.js";
import { lastSavedAt } from "./read.service.js";
import { saveSnapshot, SnapshotFailedError } from "./save.service.js";
import { publishReportUpdated } from "./socket-emit.js";

// Turning the saving of a report on, changing it and turning it off (spec 084). The routes' guard has decided that
// the caller may view, or manage, the report.

const OFF: ReportScheduleState = { on: false, keptForYears: REPORT_SNAPSHOT_YEARS };

export async function getScheduleState(db: PrismaClient, reportId: string): Promise<ReportScheduleState> {
  const schedule = await db.reportSchedule.findUnique({
    where: { reportId },
    include: { report: { select: { workspaceId: true } } },
  });
  if (!schedule) return OFF;

  let pausedReason: ReportSchedulePauseReason | null = null;
  if (!schedule.enabled) {
    pausedReason = schedule.pausedReason === "no_right" ? "no_right" : "person_left";
  } else if ((await checkCapabilityRunPause(db, schedule.report.workspaceId, "pageAutomations")).paused) {
    pausedReason = "plan";
  }
  // Read from the history, which also knows saves by hand and those from before saving was turned off.
  const savedAt = await lastSavedAt(db, reportId);
  const names = await namesOf(db, schedule.runAsUserId ? [schedule.runAsUserId] : []);
  const name = schedule.runAsUserId ? names.get(schedule.runAsUserId) : undefined;

  return {
    on: true,
    frequency: schedule.frequency as ReportScheduleFrequency,
    timeZone: schedule.timezone,
    state: pausedReason ? "paused" : "active",
    pausedReason,
    runAs: schedule.runAsUserId && name !== undefined ? { id: schedule.runAsUserId, name } : null,
    lastSavedAt: savedAt?.toISOString() ?? null,
    nextAt: pausedReason ? null : schedule.nextRunAt.toISOString(),
    missedInRow: schedule.missedInRow,
    keptForYears: REPORT_SNAPSHOT_YEARS,
  };
}

export async function putSchedule(
  db: PrismaClient,
  reportId: string,
  userId: string,
  input: PutReportScheduleInput,
  senderSocketId?: string,
): Promise<DetailedResult<ReportScheduleState>> {
  const report = await db.report.findUnique({ where: { id: reportId }, select: { workspaceId: true } });
  if (!report) return { error: "NOT_FOUND", message: "Report not found" };
  const existing = await db.reportSchedule.findUnique({ where: { reportId } });
  const { frequency, timeZone } = input;
  const now = new Date();

  if (existing?.enabled) {
    const changed = existing.frequency !== frequency || existing.timezone !== timeZone;
    if (changed) {
      await db.reportSchedule.update({
        where: { reportId },
        // A first snapshot that is still due stays due.
        data: { frequency, timezone: timeZone, ...(existing.nextRunAt > now ? { nextRunAt: replan(existing.timezone, frequency, timeZone, now) } : {}) },
      });
    }
  } else {
    const allowed = await assertCapability(db, { workspaceId: report.workspaceId }, "pageAutomations", { actorUserId: userId });
    if (!allowed.ok) return allowed.error;
    // Due at once: the first snapshot is taken now, and the tick finds it if the queue cannot be reached.
    const turnedOn = {
      frequency,
      timezone: timeZone,
      enabled: true,
      pausedReason: null,
      runAsUserId: userId,
      nextRunAt: now,
      missedInRow: 0,
      missNoticeAt: null,
    };
    await db.reportSchedule.upsert({ where: { reportId }, create: { reportId, ...turnedOn }, update: turnedOn });
    await enqueueReport(reportId);
  }

  publishReportUpdated(report.workspaceId, reportId, senderSocketId);
  return { data: await getScheduleState(db, reportId) };
}

/** The history stays. */
export async function deleteSchedule(db: PrismaClient, reportId: string, senderSocketId?: string): Promise<ReportScheduleState> {
  const report = await db.report.findUnique({ where: { id: reportId }, select: { workspaceId: true } });
  await db.reportSchedule.deleteMany({ where: { reportId } });
  if (report) publishReportUpdated(report.workspaceId, reportId, senderSocketId);
  return OFF;
}

/**
 * Saves the report now with the caller's access; it replaces a snapshot of the same day. The day is that of the
 * report's zone; while saving is off, of `callerZone`, the zone the person sees.
 */
export async function saveNow(
  db: PrismaClient,
  reportId: string,
  userId: string,
  callerZone?: string,
): Promise<ServiceResult<{ day: string }>> {
  const [report, user] = await Promise.all([
    db.report.findUnique({ where: { id: reportId }, select: { workspaceId: true, schedule: { select: { timezone: true, frequency: true } } } }),
    db.user.findUnique({ where: { id: userId }, select: { timezone: true } }),
  ]);
  if (!report) return { error: "NOT_FOUND", message: "Report not found" };
  const wanted = report.schedule?.timezone ?? callerZone ?? user?.timezone ?? "UTC";
  const timeZone = workflowV2.isValidTimeZone(wanted) ? wanted : "UTC";
  const day = workflowV2.isoDayInZone(new Date(), timeZone);
  try {
    const frequency = report.schedule?.frequency as ReportScheduleFrequency | undefined;
    const input = { reportId, workspaceId: report.workspaceId, day, timeZone, runAsUserId: userId, frequency, replace: true };
    // "exists" here means that somebody else saved in the same moment; that snapshot is as new as this one.
    const outcome = await saveSnapshot(db, input);
    if (outcome === "no_tiles") return { error: "NO_TILES", message: "This report has no tiles to save yet" };
    return { data: { day } };
  } catch (err) {
    if (err instanceof SnapshotFailedError) {
      return { error: "SNAPSHOT_FAILED", message: "None of the tiles could be calculated, so nothing was saved" };
    }
    throw err;
  }
}

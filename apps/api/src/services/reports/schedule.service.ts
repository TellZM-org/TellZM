import type { PrismaClient } from "@prisma/client";
import type { DetailedError } from "../../lib/service-result.js";
import { assertCapability } from "../../edition/entitlements.js";

/**
 * Report schedule CRUD for reports.route.ts (spec 078 T056).
 *
 * Moved out of the route handlers so the route carries no Prisma calls; the
 * route's workspaceGuard has already established that the caller is an
 * active member of the report's workspace before these run.
 */

export type ReportScheduleInput = {
  frequency?: string;
  timezone?: string;
  enabled?: boolean;
};

export async function getReportSchedule(prisma: PrismaClient, reportId: string) {
  return prisma.reportSchedule.findUnique({ where: { reportId } });
}

/**
 * Update the schedule when one exists, otherwise create it. The caller
 * distinguishes the two outcomes to keep the route's 200-vs-201 statuses.
 *
 * Spec 078 T165: report schedules are covered by the pageAutomations plan
 * capability. CREATING a schedule is gated; updating, enabling/disabling or
 * deleting an existing schedule is never refused.
 */
export async function upsertReportSchedule(
  prisma: PrismaClient,
  reportId: string,
  input: ReportScheduleInput,
): Promise<{ created: boolean; schedule: Awaited<ReturnType<typeof getReportSchedule>> } | DetailedError> {
  const existing = await getReportSchedule(prisma, reportId);
  if (existing) {
    const updated = await prisma.reportSchedule.update({
      where: { id: existing.id },
      data: {
        frequency: input.frequency ?? existing.frequency,
        timezone: input.timezone ?? existing.timezone,
        enabled: input.enabled ?? existing.enabled,
      },
    });
    return { created: false, schedule: updated };
  }
  const report = await prisma.report.findUnique({
    where: { id: reportId },
    select: { workspaceId: true },
  });
  if (!report) {
    return { error: "NOT_FOUND", message: "Report not found" };
  }
  const capGate = await assertCapability(prisma, { workspaceId: report.workspaceId }, "pageAutomations");
  if (!capGate.ok) return capGate.error;
  const created = await prisma.reportSchedule.create({
    data: {
      reportId,
      frequency: input.frequency ?? "daily",
      timezone: input.timezone ?? "UTC",
      enabled: input.enabled ?? true,
      nextRunAt: new Date(Date.now() + 86400000),
    },
  });
  return { created: true, schedule: created };
}

export async function deleteReportSchedule(prisma: PrismaClient, reportId: string): Promise<void> {
  await prisma.reportSchedule.deleteMany({ where: { reportId } });
}

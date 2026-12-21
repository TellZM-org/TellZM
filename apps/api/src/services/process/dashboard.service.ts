import type { PrismaClient } from "@prisma/client";

type Template = { id: string; workspaceId: string; slaHours: number; projectId: string };
type VerifyResult =
  | { ok: true; template: Template }
  | { ok: false; error: "NOT_FOUND" | "FORBIDDEN"; message: string };

async function verifyTemplateMember(
  prisma: PrismaClient,
  templateId: string,
  userId: string,
): Promise<VerifyResult> {
  const template = await prisma.processTemplate.findUnique({
    where: { id: templateId },
    select: { id: true, workspaceId: true, slaHours: true, projectId: true },
  });
  if (!template) return { ok: false, error: "NOT_FOUND", message: "Process template not found" };
  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: template.workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
    },
  });
  if (!member) return { ok: false, error: "NOT_FOUND", message: "Process template not found" };
  return { ok: true, template };
}

// Project IDs that count toward the template's instances: the template's own
// project + every cloned project. The template's own project is included so
// metrics aggregate across template + clones (per spec clarification Q1).
async function getInstanceProjectIds(prisma: PrismaClient, template: { id: string; projectId: string }) {
  const clones = await prisma.project.findMany({
    where: { processTemplateId: template.id },
    select: { id: true },
  });
  const ids = new Set<string>([template.projectId, ...clones.map((c) => c.id)]);
  return Array.from(ids);
}

export async function getDashboard(
  prisma: PrismaClient,
  templateId: string,
  userId: string,
  days = 30,
) {
  const result = await verifyTemplateMember(prisma, templateId, userId);
  if (!result.ok) return { error: result.error, message: result.message };
  const { template } = result;

  const clampedDays = Math.max(1, Math.min(365, days));
  const since = new Date(Date.now() - clampedDays * 24 * 60 * 60 * 1000);
  const slaCutoff = new Date(Date.now() - template.slaHours * 60 * 60 * 1000);

  const projectIds = await getInstanceProjectIds(prisma, template);

  // Current snapshot — computed live so the dashboard never lags by a day.
  const [totalTasks, tasksWithGuidance, allInstanceProjects, completedInRange, errorRows, reworkCount, flaggedItems] =
    await Promise.all([
      prisma.task.count({ where: { projectId: { in: projectIds } } }),
      prisma.task.count({
        where: {
          projectId: { in: projectIds },
          OR: [
            { processGuidance: { not: undefined } },
            { checklistItems: { some: {} } },
          ],
        },
      }),
      prisma.project.findMany({
        where: { id: { in: projectIds }, archivedAt: null },
        select: { id: true, createdAt: true, processCompletedAt: true },
      }),
      prisma.project.findMany({
        where: {
          id: { in: projectIds },
          processCompletedAt: { gte: since },
        },
        select: { id: true, createdAt: true, processCompletedAt: true },
      }),
      prisma.processErrorLog.groupBy({
        by: ["reasonCategory"],
        where: { processTemplateId: templateId, createdAt: { gte: since } },
        _count: { id: true },
      }),
      prisma.task.count({
        where: { projectId: { in: projectIds }, reopenedAt: { gte: since } },
      }),
      prisma.checklistItem.findMany({
        where: {
          task: { projectId: { in: projectIds } },
          flagCount: { gt: 0 },
          feedbackFlags: { some: { resolvedAt: null } },
        },
        select: { id: true, title: true, flagCount: true },
        orderBy: { flagCount: "desc" },
        take: 10,
      }),
    ]);

  const queueDepth = allInstanceProjects.filter((p) => !p.processCompletedAt).length;
  const overdueCount = allInstanceProjects.filter(
    (p) => !p.processCompletedAt && p.createdAt < slaCutoff,
  ).length;

  // Cycle time + SLA compliance for instances completed in the window
  let avgCycleTimeSec = 0;
  let slaCompliancePct = 100;
  if (completedInRange.length > 0) {
    const slaSeconds = template.slaHours * 3600;
    let totalCycleSec = 0;
    let compliant = 0;
    for (const p of completedInRange) {
      const cycle = (p.processCompletedAt!.getTime() - p.createdAt.getTime()) / 1000;
      totalCycleSec += cycle;
      if (cycle <= slaSeconds) compliant += 1;
    }
    avgCycleTimeSec = Math.round(totalCycleSec / completedInRange.length);
    slaCompliancePct = Math.round((compliant / completedInRange.length) * 100);
  }

  const totalErrors = errorRows.reduce((s, r) => s + r._count.id, 0);
  const errorRate = totalTasks > 0 ? totalErrors / totalTasks : 0;
  const reworkRate = totalTasks > 0 ? reworkCount / totalTasks : 0;
  const healthPct = totalTasks > 0 ? Math.round((tasksWithGuidance / totalTasks) * 100) : 0;

  const topFailureCategories = errorRows
    .sort((a, b) => b._count.id - a._count.id)
    .slice(0, 5)
    .map((r) => ({
      category: r.reasonCategory,
      count: r._count.id,
      percentage: totalErrors > 0 ? Math.round((r._count.id / totalErrors) * 100) : 0,
    }));

  // Trend — read pre-computed snapshots for the requested window. The worker
  // populates one row per day (UTC midnight). Today's data point is computed
  // live above; older points come from snapshots.
  const snapshots = await prisma.processMetricSnapshot.findMany({
    where: { processTemplateId: templateId, date: { gte: since } },
    orderBy: { date: "asc" },
  });

  const trend = snapshots.map((s) => ({
    date: s.date.toISOString().slice(0, 10),
    instancesCreated: s.instancesCreated,
    instancesCompleted: s.instancesCompleted,
    errorsLogged: s.errorsLogged,
    reworkCount: s.reworkCount,
    avgCycleTimeSec: s.avgCycleTimeSec,
    slaCompliancePct: s.slaCompliancePct,
  }));

  return {
    data: {
      template: {
        id: templateId,
        slaHours: template.slaHours,
      },
      current: {
        queueDepth,
        overdueCount,
        errorRate,
        reworkRate,
        slaCompliancePct,
        avgCycleTimeSec,
        healthPct,
      },
      trend,
      topFailureCategories,
      flaggedChecklistItems: flaggedItems.map((i) => ({
        itemId: i.id,
        text: i.title,
        flagCount: i.flagCount,
      })),
    },
  };
}

export async function getQueue(
  prisma: PrismaClient,
  templateId: string,
  userId: string,
  status: "active" | "overdue" | "all" = "active",
) {
  const result = await verifyTemplateMember(prisma, templateId, userId);
  if (!result.ok) return { error: result.error, message: result.message };
  const { template } = result;

  const slaCutoff = new Date(Date.now() - template.slaHours * 60 * 60 * 1000);

  const projects = await prisma.project.findMany({
    where: {
      OR: [{ id: template.projectId }, { processTemplateId: templateId }],
      archivedAt: null,
      ...(status === "active" && { processCompletedAt: null }),
      ...(status === "overdue" && {
        processCompletedAt: null,
        createdAt: { lt: slaCutoff },
      }),
    },
    include: {
      _count: { select: { tasks: true } },
      tasks: {
        select: { id: true, status: true },
      },
    },
    orderBy: { createdAt: "asc" },
  });

  const items = projects.map((p) => {
    const slaDeadline = new Date(p.createdAt.getTime() + template.slaHours * 60 * 60 * 1000);
    const isOverdue = !p.processCompletedAt && Date.now() > slaDeadline.getTime();
    const total = p.tasks.length;
    const done = p.tasks.filter((t) => t.status === "done" || t.status === "completed").length;
    return {
      projectId: p.id,
      name: p.name,
      slug: p.slug,
      createdAt: p.createdAt.toISOString(),
      processCompletedAt: p.processCompletedAt?.toISOString() ?? null,
      slaDeadline: slaDeadline.toISOString(),
      isOverdue,
      completionPct: total > 0 ? Math.round((done / total) * 100) : 0,
      isTemplateOwn: p.id === template.projectId,
    };
  });

  return { data: items };
}

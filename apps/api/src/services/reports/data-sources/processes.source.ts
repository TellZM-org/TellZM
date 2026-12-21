import type { PrismaClient } from "@prisma/client";
import type { WidgetConfig } from "@axon/shared-types";

function getDateRange(config: WidgetConfig): { gte?: Date; lte?: Date } {
  if (config.timeRange.from && config.timeRange.to) {
    return { gte: new Date(config.timeRange.from), lte: new Date(config.timeRange.to) };
  }
  const presetDays: Record<string, number> = { "7d": 7, "30d": 30, "90d": 90, "365d": 365 };
  const days = presetDays[config.timeRange.preset ?? "30d"];
  if (!days) return {};
  return { gte: new Date(Date.now() - days * 86400000) };
}

export async function queryProcessMetric(
  prisma: PrismaClient,
  workspaceId: string,
  _userId: string,
  config: WidgetConfig,
): Promise<unknown> {
  const templateWhere = config.sourceIds?.length
    ? { id: { in: config.sourceIds }, workspaceId }
    : { workspaceId, archivedAt: null };
  const templates = await prisma.processTemplate.findMany({
    where: templateWhere,
    select: { id: true, slaHours: true, projectId: true, project: { select: { name: true } } },
  });
  if (templates.length === 0) return { series: [] };

  const dateRange = getDateRange(config);

  switch (config.metric) {
    case "error_rate_trend": {
      const snapshots = await prisma.processMetricSnapshot.findMany({
        where: {
          processTemplateId: { in: templates.map((t) => t.id) },
          ...(dateRange.gte ? { date: dateRange } : {}),
        },
        orderBy: { date: "asc" },
      });
      const data = snapshots.map((s) => ({
        x: s.date.toISOString().slice(0, 10),
        y: (s.errorsLogged / Math.max(1, s.instancesCompleted)) * 100,
      }));
      return { series: [{ name: "Error rate %", data }] };
    }
    case "sla_compliance": {
      const snapshots = await prisma.processMetricSnapshot.findMany({
        where: {
          processTemplateId: { in: templates.map((t) => t.id) },
          ...(dateRange.gte ? { date: dateRange } : {}),
        },
        orderBy: { date: "asc" },
      });
      const data = snapshots
        .filter((s) => s.slaCompliancePct !== null)
        .map((s) => ({ x: s.date.toISOString().slice(0, 10), y: s.slaCompliancePct! }));
      return { series: [{ name: "SLA compliance %", data }] };
    }
    case "top_failure_categories": {
      const errors = await prisma.processErrorLog.groupBy({
        by: ["reasonCategory"],
        where: {
          processTemplateId: { in: templates.map((t) => t.id) },
          ...(dateRange.gte ? { createdAt: dateRange } : {}),
        },
        _count: { id: true },
      });
      return {
        series: errors
          .sort((a, b) => b._count.id - a._count.id)
          .map((e) => ({ label: e.reasonCategory, value: e._count.id })),
      };
    }
    case "queue_depth": {
      let total = 0;
      for (const t of templates) {
        const count = await prisma.project.count({
          where: {
            OR: [{ id: t.projectId }, { processTemplateId: t.id }],
            processCompletedAt: null,
            archivedAt: null,
          },
        });
        total += count;
      }
      return { value: total, label: "Queue depth" };
    }
    case "instances_completed": {
      let total = 0;
      for (const t of templates) {
        const count = await prisma.project.count({
          where: {
            OR: [{ id: t.projectId }, { processTemplateId: t.id }],
            processCompletedAt: { not: null },
            ...(dateRange.gte ? { processCompletedAt: dateRange } : {}),
          },
        });
        total += count;
      }
      return { value: total, label: "Instances completed" };
    }
    case "rework_rate": {
      const totalTasks = await prisma.task.count({
        where: { project: { processTemplateId: { in: templates.map((t) => t.id) } }, deletedAt: null },
      });
      const reworked = await prisma.task.count({
        where: {
          project: { processTemplateId: { in: templates.map((t) => t.id) } },
          reopenedAt: { not: null },
          deletedAt: null,
        },
      });
      return { value: totalTasks > 0 ? Math.round((reworked / totalTasks) * 100) : 0, max: 100, label: "Rework rate %" };
    }
    default:
      return { value: 0, label: config.metric };
  }
}

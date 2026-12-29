import type { Prisma, PrismaClient } from "@prisma/client";
import type { WidgetConfig } from "@axon/shared-types";
import { hasCapability } from "../../permission-resolver.service.js";
import { getProjectAccess, projectWhere, taskWhere } from "../../project-access/index.js";
import type { MetricOptions } from "./projects.source.js";

function getDateRange(config: WidgetConfig): { gte?: Date; lte?: Date } {
  if (config.timeRange.from && config.timeRange.to) {
    return { gte: new Date(config.timeRange.from), lte: new Date(config.timeRange.to) };
  }
  const presetDays: Record<string, number> = { "7d": 7, "30d": 30, "90d": 90, "365d": 365 };
  const days = presetDays[config.timeRange.preset ?? "30d"];
  if (!days) return {};
  return { gte: new Date(Date.now() - days * 86400000) };
}

/** Metrics read from the daily figures of a process, which are sums over all its runs and cannot be split later. */
const DAILY_METRICS = new Set(["error_rate_trend", "sla_compliance"]);
export const DAILY_FIGURES_REFUSED = "This figure is only shown to people who can see every project of the workspace";

/**
 * Figures of processes, of the projects open to the person (spec 086): the process stands in a project, and so does each
 * of its runs. Tasks that are only assigned to them do not count.
 */
export async function queryProcessMetric(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  config: WidgetConfig,
  options: MetricOptions = {},
): Promise<unknown> {
  if (!(await hasCapability(prisma, userId, workspaceId, "view_processes"))) throw new Error("Your role does not include viewing processes");
  const access = await getProjectAccess(prisma, userId, workspaceId);
  const isDaily = DAILY_METRICS.has(config.metric);
  if (isDaily && !access.all) throw new Error(DAILY_FIGURES_REFUSED);

  const templates = await prisma.processTemplate.findMany({
    where: {
      workspaceId,
      ...(config.sourceIds?.length ? { id: { in: config.sourceIds } } : { archivedAt: null }),
      project: projectWhere(access),
    },
    select: { id: true, projectId: true },
  });
  const templateIds = templates.map((t) => t.id);
  if (options.onProjects) {
    const runs: Prisma.ProjectWhereInput = { processTemplateId: { in: templateIds } };
    // The daily figures also hold the runs that were deleted since.
    const rows = await prisma.project.findMany({ where: isDaily ? runs : projectWhere(access, runs), select: { id: true } });
    options.onProjects([...templates.map((t) => t.projectId), ...rows.map((run) => run.id)]);
  }
  if (templates.length === 0) return { series: [] };

  const dateRange = getDateRange(config);
  /** The project of a process and its runs, as far as they are open. */
  const projectsOf = (template: { id: string; projectId: string }, state: Prisma.ProjectWhereInput) =>
    projectWhere(access, { OR: [{ id: template.projectId }, { processTemplateId: template.id }] }, state);

  switch (config.metric) {
    case "error_rate_trend": {
      const snapshots = await prisma.processMetricSnapshot.findMany({
        where: {
          processTemplateId: { in: templateIds },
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
          processTemplateId: { in: templateIds },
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
      const where: Prisma.ProcessErrorLogWhereInput = {
        processTemplateId: { in: templateIds },
        task: taskWhere(access, { assigned: false }),
        ...(dateRange.gte ? { createdAt: dateRange } : {}),
      };
      // The task may have moved since: its project of today belongs to the figure too.
      const tasks = await prisma.processErrorLog.findMany({ where, distinct: ["taskId"], select: { task: { select: { projectId: true } } } });
      options.onProjects?.(tasks.map(({ task }) => task.projectId));
      const errors = await prisma.processErrorLog.groupBy({ by: ["reasonCategory"], where, _count: { id: true } });
      return {
        series: errors
          .sort((a, b) => b._count.id - a._count.id)
          .map((e) => ({ label: e.reasonCategory, value: e._count.id })),
      };
    }
    case "queue_depth": {
      let total = 0;
      for (const t of templates) {
        total += await prisma.project.count({ where: projectsOf(t, { processCompletedAt: null, archivedAt: null }) });
      }
      return { value: total, label: "Queue depth" };
    }
    case "instances_completed": {
      const completed = { processCompletedAt: dateRange.gte ? dateRange : { not: null } };
      let total = 0;
      for (const t of templates) {
        total += await prisma.project.count({ where: projectsOf(t, completed) });
      }
      return { value: total, label: "Instances completed" };
    }
    case "rework_rate": {
      const inRuns: Prisma.TaskWhereInput = { project: { processTemplateId: { in: templateIds } }, deletedAt: null };
      const totalTasks = await prisma.task.count({ where: taskWhere(access, { assigned: false }, inRuns) });
      const reworked = await prisma.task.count({ where: taskWhere(access, { assigned: false }, inRuns, { reopenedAt: { not: null } }) });
      return { value: totalTasks > 0 ? Math.round((reworked / totalTasks) * 100) : 0, max: 100, label: "Rework rate %" };
    }
    default:
      return { value: 0, label: config.metric };
  }
}

import type { PrismaClient } from "@prisma/client";
import { executeReportQueries } from "./query-engine.js";

export async function createSnapshot(prisma: PrismaClient, reportId: string) {
  const report = await prisma.report.findUnique({
    where: { id: reportId },
    include: { widgets: { where: { deletedAt: null } } },
  });
  if (!report) throw new Error("Report not found");

  const widgetConfigs = report.widgets.map((w) => ({
    widgetId: w.id,
    config: w.config as Record<string, unknown>,
  }));

  const result = await executeReportQueries(
    prisma,
    report.workspaceId,
    report.createdById,
    widgetConfigs as Parameters<typeof executeReportQueries>[3],
  );

  const widgetValues: Record<string, unknown> = {};
  for (const w of result.widgets) {
    widgetValues[w.widgetId] = {
      status: w.status,
      data: w.data,
      error: w.error,
    };
  }

  const snapshotDate = new Date();
  snapshotDate.setHours(0, 0, 0, 0);

  return prisma.reportSnapshot.upsert({
    where: { reportId_snapshotDate: { reportId, snapshotDate } },
    update: { widgetValues: JSON.parse(JSON.stringify(widgetValues)) },
    create: { reportId, snapshotDate, widgetValues: JSON.parse(JSON.stringify(widgetValues)) },
  });
}

export async function listSnapshots(
  prisma: PrismaClient,
  reportId: string,
  from?: string,
  to?: string,
  limit = 90,
) {
  const where: Record<string, unknown> = { reportId };
  if (from || to) {
    const dateFilter: Record<string, Date> = {};
    if (from) dateFilter.gte = new Date(from);
    if (to) dateFilter.lte = new Date(to);
    where.snapshotDate = dateFilter;
  }
  const items = await prisma.reportSnapshot.findMany({
    where,
    orderBy: { snapshotDate: "desc" },
    take: Math.min(limit, 365),
  });
  return { items, total: items.length };
}

export async function getWidgetTrend(
  prisma: PrismaClient,
  reportId: string,
  widgetId: string,
  from?: string,
  to?: string,
) {
  const { items } = await listSnapshots(prisma, reportId, from, to, 365);
  const data = items
    .map((s) => {
      const values = s.widgetValues as Record<string, { data?: { value?: number } }>;
      const entry = values[widgetId];
      const val = typeof entry?.data?.value === "number" ? entry.data.value : null;
      if (val === null) return null;
      return { x: s.snapshotDate.toISOString().slice(0, 10), y: val };
    })
    .filter(Boolean)
    .reverse() as Array<{ x: string; y: number }>;

  return { series: [{ name: "Historical", data }] };
}

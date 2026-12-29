import type { PrismaClient, Prisma } from "@prisma/client";
import type { CreateWidgetInput, UpdateWidgetInput, BatchLayoutInput } from "@axon/shared-types";
import type { BelongsFn } from "../../lib/workspace-guard.js";
import { decideScopedAccess } from "../permission-resolver.service.js";

async function verifyReportAccess(prisma: PrismaClient, reportId: string, userId: string) {
  const report = await prisma.report.findUnique({
    where: { id: reportId },
    select: { id: true, workspaceId: true, createdById: true },
  });
  if (!report) return null;
  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: report.workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
    },
  });
  if (!member) return null;
  // The same rule as for the report itself (`verifyCanEdit` in report.service.ts).
  const decision = await decideScopedAccess(prisma, userId, report.workspaceId, "manage_reports", [report.createdById]);
  return { report, canEdit: decision === "allowed" };
}

export async function addWidget(
  prisma: PrismaClient,
  reportId: string,
  userId: string,
  data: CreateWidgetInput,
) {
  const access = await verifyReportAccess(prisma, reportId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Report not found" };
  if (!access.canEdit) return { error: "FORBIDDEN" as const, message: "Cannot edit this report" };

  const widget = await prisma.reportWidget.create({
    data: {
      reportId,
      title: data.title,
      widgetType: data.widgetType,
      config: data.config as unknown as Prisma.InputJsonValue,
      gridX: data.gridX,
      gridY: data.gridY,
      gridW: data.gridW,
      gridH: data.gridH,
    },
  });
  return { data: widget };
}

export async function updateWidget(
  prisma: PrismaClient,
  reportId: string,
  widgetId: string,
  userId: string,
  data: UpdateWidgetInput,
) {
  const access = await verifyReportAccess(prisma, reportId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Report not found" };
  if (!access.canEdit) return { error: "FORBIDDEN" as const, message: "Cannot edit this report" };

  const existing = await prisma.reportWidget.findFirst({
    where: { id: widgetId, reportId },
  });
  if (!existing) return { error: "NOT_FOUND" as const, message: "Widget not found" };

  const updateData: Prisma.ReportWidgetUpdateInput = {};
  if (data.title !== undefined) updateData.title = data.title;
  if (data.widgetType !== undefined) updateData.widgetType = data.widgetType;
  if (data.config !== undefined) updateData.config = data.config as unknown as Prisma.InputJsonValue;
  if (data.gridX !== undefined) updateData.gridX = data.gridX;
  if (data.gridY !== undefined) updateData.gridY = data.gridY;
  if (data.gridW !== undefined) updateData.gridW = data.gridW;
  if (data.gridH !== undefined) updateData.gridH = data.gridH;

  const updated = await prisma.reportWidget.update({
    where: { id: widgetId },
    data: updateData,
  });
  return { data: updated };
}

export async function deleteWidget(
  prisma: PrismaClient,
  reportId: string,
  widgetId: string,
  userId: string,
) {
  const access = await verifyReportAccess(prisma, reportId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Report not found" };
  if (!access.canEdit) return { error: "FORBIDDEN" as const, message: "Cannot edit this report" };

  const existing = await prisma.reportWidget.findFirst({
    where: { id: widgetId, reportId },
  });
  if (!existing) return { error: "NOT_FOUND" as const, message: "Widget not found" };

  await prisma.reportWidget.delete({ where: { id: widgetId } });
  return { data: { deleted: true } };
}

export async function batchUpdateLayout(
  prisma: PrismaClient,
  reportId: string,
  userId: string,
  items: BatchLayoutInput["items"],
) {
  const access = await verifyReportAccess(prisma, reportId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Report not found" };
  if (!access.canEdit) return { error: "FORBIDDEN" as const, message: "Cannot edit this report" };

  // The widget ids arrive in the request BODY, which the URL guard cannot
  // see (spec 078 §2 item 5): every widget in the batch must belong to the
  // report in the URL, and a foreign id answers the same NOT_FOUND as a
  // missing one.
  const widgetIds = items.map((item) => item.widgetId);
  const owned = await prisma.reportWidget.findMany({
    where: { id: { in: widgetIds }, reportId },
    select: { id: true },
  });
  if (owned.length !== new Set(widgetIds).size) {
    return { error: "NOT_FOUND" as const, message: "Widget not found" };
  }

  await prisma.$transaction(
    items.map((item) =>
      prisma.reportWidget.update({
        where: { id: item.widgetId },
        data: { gridX: item.gridX, gridY: item.gridY, gridW: item.gridW, gridH: item.gridH },
      }),
    ),
  );
  return { data: { updated: items.length } };
}

/**
 * Belongs-check for the reports guard: a :widgetId in the URL must name a
 * widget of the :reportId in the same URL (contract §2 item 4). Routes
 * without both params pass trivially.
 */
export const widgetBelongsToReport: BelongsFn = async (
  prisma: PrismaClient,
  _scope: { workspaceId: string; parentId?: string },
  params: Record<string, string | undefined>,
): Promise<boolean> => {
  if (!params.widgetId || !params.reportId) return true;
  const widget = await prisma.reportWidget.findUnique({
    where: { id: params.widgetId },
    select: { reportId: true },
  });
  return widget?.reportId === params.reportId;
};

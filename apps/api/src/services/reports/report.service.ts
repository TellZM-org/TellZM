import type { PrismaClient, Prisma } from "@prisma/client";
import { decideScopedAccess } from "../permission-resolver.service.js";

async function verifyWorkspaceMember(prisma: PrismaClient, workspaceId: string, userId: string) {
  return prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
}

async function verifyCanEdit(prisma: PrismaClient, reportId: string, userId: string) {
  const report = await prisma.report.findUnique({
    where: { id: reportId },
    select: { id: true, workspaceId: true, createdById: true },
  });
  if (!report) return null;
  const member = await verifyWorkspaceMember(prisma, report.workspaceId, userId);
  if (!member) return null;
  // The role decides, with its scope: "own" reaches the person's reports,
  // "team" a teammate's, "workspace" all (spec 081). The routes ask the same.
  const decision = await decideScopedAccess(prisma, userId, report.workspaceId, "manage_reports", [report.createdById]);
  return { report, member, canEdit: decision === "allowed" };
}

const REPORT_INCLUDE = {
  widgets: { orderBy: { sortOrder: "asc" as const } },
  createdBy: { select: { id: true, name: true, email: true, avatarUrl: true } },
  _count: { select: { widgets: true } },
};

export async function createReport(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  data: { name: string; description?: string },
) {
  const member = await verifyWorkspaceMember(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };

  const report = await prisma.report.create({
    data: { workspaceId, createdById: userId, name: data.name, description: data.description },
    include: REPORT_INCLUDE,
  });
  return { data: report };
}

export async function getReport(prisma: PrismaClient, reportId: string, userId: string) {
  const report = await prisma.report.findFirst({
    where: { id: reportId, deletedAt: null },
    include: REPORT_INCLUDE,
  });
  if (!report) return { error: "NOT_FOUND" as const, message: "Report not found" };
  const member = await verifyWorkspaceMember(prisma, report.workspaceId, userId);
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };
  return { data: report };
}

export async function listReports(prisma: PrismaClient, workspaceId: string, userId: string) {
  const member = await verifyWorkspaceMember(prisma, workspaceId, userId);
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };

  // Auto-generate starter report from "Workspace Overview" template if no reports exist
  const count = await prisma.report.count({ where: { workspaceId } });
  if (count === 0) {
    try {
      const tpl = await prisma.reportTemplate.findFirst({
        where: { isSystem: true, name: "Workspace Overview" },
      });
      if (tpl) {
        const fixtures = tpl.widgetConfigs as unknown as Array<{
          title: string; widgetType: string; config: object;
          gridX: number; gridY: number; gridW: number; gridH: number;
        }>;
        await prisma.report.create({
          data: {
            workspaceId,
            name: "Workspace Overview",
            description: "Auto-generated starter report. Edit or delete anytime.",
            createdById: userId,
            isStarter: true,
            widgets: {
              create: fixtures.map((w, i) => ({
                title: w.title,
                widgetType: w.widgetType,
                config: w.config as Prisma.InputJsonValue,
                gridX: w.gridX, gridY: w.gridY, gridW: w.gridW, gridH: w.gridH,
                sortOrder: i,
              })),
            },
          },
        });
      }
    } catch { /* race condition — another request may have created it */ }
  }

  const reports = await prisma.report.findMany({
    where: { workspaceId, deletedAt: null },
    include: {
      createdBy: { select: { id: true, name: true, email: true, avatarUrl: true } },
      _count: { select: { widgets: true } },
    },
    orderBy: { updatedAt: "desc" },
  });
  return { data: reports };
}

export async function updateReport(
  prisma: PrismaClient,
  reportId: string,
  userId: string,
  data: { name?: string; description?: string | null },
) {
  const access = await verifyCanEdit(prisma, reportId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Report not found" };
  if (!access.canEdit) return { error: "FORBIDDEN" as const, message: "Only the creator or an admin can edit" };

  const updated = await prisma.report.update({
    where: { id: reportId },
    data: {
      ...(data.name !== undefined && { name: data.name }),
      ...(data.description !== undefined && { description: data.description }),
    },
    include: REPORT_INCLUDE,
  });
  return { data: updated };
}

export async function deleteReport(prisma: PrismaClient, reportId: string, userId: string) {
  const access = await verifyCanEdit(prisma, reportId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Report not found" };
  if (!access.canEdit) return { error: "FORBIDDEN" as const, message: "Only the creator or an admin can delete" };

  const { cascadeSoftDelete } = await import("../soft-delete.service.js");
  return cascadeSoftDelete(prisma, "Report", reportId, userId);
}

export async function duplicateReport(prisma: PrismaClient, reportId: string, userId: string) {
  const existing = await prisma.report.findUnique({
    where: { id: reportId },
    include: { widgets: true },
  });
  if (!existing) return { error: "NOT_FOUND" as const, message: "Report not found" };
  const member = await verifyWorkspaceMember(prisma, existing.workspaceId, userId);
  if (!member) return { error: "FORBIDDEN" as const, message: "Not a workspace member" };

  const copy = await prisma.report.create({
    data: {
      workspaceId: existing.workspaceId,
      createdById: userId,
      name: `${existing.name} (copy)`,
      description: existing.description,
      widgets: {
        create: existing.widgets.map((w) => ({
          title: w.title,
          widgetType: w.widgetType,
          config: w.config as Prisma.InputJsonValue,
          gridX: w.gridX,
          gridY: w.gridY,
          gridW: w.gridW,
          gridH: w.gridH,
          sortOrder: w.sortOrder,
        })),
      },
    },
    include: REPORT_INCLUDE,
  });
  return { data: copy };
}

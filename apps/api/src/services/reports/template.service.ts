import type { PrismaClient, Prisma } from "@prisma/client";
import { getCapabilityScope } from "../permission-resolver.service.js";
import { PERSON } from "../../lib/person-select.js";

export async function listTemplates(prisma: PrismaClient, workspaceId: string) {
  return prisma.reportTemplate.findMany({
    where: { OR: [{ isSystem: true }, { workspaceId }] },
    orderBy: [{ isSystem: "desc" }, { name: "asc" }],
    include: { createdBy: { select: PERSON } },
  });
}

/** Everybody starts reports from the templates, so changing them needs the right to manage all reports. */
async function managesTemplates(prisma: PrismaClient, workspaceId: string, userId: string): Promise<boolean> {
  return (await getCapabilityScope(prisma, userId, workspaceId, "manage_reports")) === "workspace";
}

export async function createTemplateFromReport(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  sourceReportId: string,
  name: string,
  description?: string,
  category?: string,
) {
  if (!(await managesTemplates(prisma, workspaceId, userId))) {
    return { error: "FORBIDDEN" as const, message: "Your role does not let you make report templates" };
  }

  const report = await prisma.report.findUnique({
    where: { id: sourceReportId },
    include: { widgets: true },
  });
  if (!report || report.workspaceId !== workspaceId) {
    return { error: "NOT_FOUND" as const, message: "Report not found" };
  }

  const widgetConfigs = report.widgets.map((w) => ({
    title: w.title,
    widgetType: w.widgetType,
    config: w.config,
    gridX: w.gridX,
    gridY: w.gridY,
    gridW: w.gridW,
    gridH: w.gridH,
  }));

  const template = await prisma.reportTemplate.create({
    data: {
      workspaceId,
      name,
      description,
      category,
      widgetConfigs: widgetConfigs as unknown as Prisma.InputJsonValue,
      createdById: userId,
    },
  });
  return { data: template };
}

export async function instantiateTemplate(
  prisma: PrismaClient,
  templateId: string,
  workspaceId: string,
  userId: string,
  name?: string,
) {
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
  if (!member) return { error: "NOT_FOUND" as const, message: "Template not found" };

  const template = await prisma.reportTemplate.findUnique({ where: { id: templateId } });
  if (!template) return { error: "NOT_FOUND" as const, message: "Template not found" };
  if (template.workspaceId && template.workspaceId !== workspaceId) {
    return { error: "NOT_FOUND" as const, message: "Template not found" };
  }

  const fixtures = template.widgetConfigs as unknown as Array<{
    title: string; widgetType: string; config: object;
    gridX: number; gridY: number; gridW: number; gridH: number;
  }>;

  const report = await prisma.report.create({
    data: {
      workspaceId,
      name: name ?? `${template.name} — ${new Date().toISOString().slice(0, 10)}`,
      createdById: userId,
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
  return { data: { reportId: report.id } };
}

export async function deleteTemplate(
  prisma: PrismaClient,
  templateId: string,
  userId: string,
  expectedWorkspaceId?: string,
) {
  const template = await prisma.reportTemplate.findUnique({ where: { id: templateId } });
  if (!template) return { error: "NOT_FOUND" as const, message: "Template not found" };
  if (expectedWorkspaceId && template.workspaceId && template.workspaceId !== expectedWorkspaceId) {
    return { error: "NOT_FOUND" as const, message: "Template not found" };
  }
  if (template.isSystem) return { error: "FORBIDDEN" as const, message: "System templates cannot be deleted" };
  if (!template.workspaceId) return { error: "FORBIDDEN" as const, message: "Cannot delete system template" };

  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: template.workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
    },
  });
  if (!member) {
    return { error: "NOT_FOUND" as const, message: "Template not found" };
  }
  if (!(await managesTemplates(prisma, template.workspaceId, userId))) {
    return { error: "FORBIDDEN" as const, message: "Your role does not let you delete report templates" };
  }

  await prisma.reportTemplate.delete({ where: { id: templateId } });
  return { data: { deleted: true } };
}

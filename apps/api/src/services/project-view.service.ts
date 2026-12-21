import type { PrismaClient, Prisma } from "@prisma/client";
import type { CreateProjectViewInput, UpdateProjectViewInput } from "@axon/shared-types";

async function verifyProjectMembership(prisma: PrismaClient, projectId: string, userId: string) {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, workspaceId: true },
  });
  if (!project) return null;

  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: project.workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
    },
  });
  if (!member) return null;

  return { project, member };
}

export async function listViews(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
) {
  const access = await verifyProjectMembership(prisma, projectId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Project not found" };

  const views = await prisma.projectView.findMany({
    where: { projectId },
    orderBy: { sortOrder: "asc" },
  });

  return { data: views };
}

export async function createView(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
  data: CreateProjectViewInput,
) {
  const access = await verifyProjectMembership(prisma, projectId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Project not found" };
  if (access.member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

  // If this view is set as default, unset other defaults
  if (data.isDefault) {
    await prisma.projectView.updateMany({
      where: { projectId, isDefault: true },
      data: { isDefault: false },
    });
  }

  const view = await prisma.projectView.create({
    data: {
      projectId,
      name: data.name,
      type: data.type,
      config: (data.config ?? {}) as Prisma.InputJsonValue,
      isDefault: data.isDefault ?? false,
      sortOrder: data.sortOrder ?? 0,
    },
  });

  return { data: view };
}

export async function updateView(
  prisma: PrismaClient,
  viewId: string,
  userId: string,
  data: UpdateProjectViewInput,
  expectedProjectId?: string,
) {
  const view = await prisma.projectView.findUnique({
    where: { id: viewId },
    select: { id: true, projectId: true },
  });
  if (!view || (expectedProjectId && view.projectId !== expectedProjectId)) {
    return { error: "NOT_FOUND" as const, message: "View not found" };
  }

  const access = await verifyProjectMembership(prisma, view.projectId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "View not found" };
  if (access.member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

  // If setting as default, unset other defaults
  if (data.isDefault) {
    await prisma.projectView.updateMany({
      where: { projectId: view.projectId, isDefault: true, id: { not: viewId } },
      data: { isDefault: false },
    });
  }

  const updateData: Prisma.ProjectViewUpdateInput = {};
  if (data.name !== undefined) updateData.name = data.name;
  if (data.isDefault !== undefined) updateData.isDefault = data.isDefault;
  if (data.sortOrder !== undefined) updateData.sortOrder = data.sortOrder;
  if (data.config !== undefined) updateData.config = data.config as Prisma.InputJsonValue;

  const updated = await prisma.projectView.update({
    where: { id: viewId },
    data: updateData,
  });

  return { data: updated };
}

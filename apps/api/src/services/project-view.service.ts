import type { PrismaClient, Prisma } from "@prisma/client";
import type { CreateProjectViewInput, UpdateProjectViewInput } from "@axon/shared-types";
import { asMissing, openProject } from "./project-access/index.js";

export async function listViews(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
) {
  const access = await openProject(prisma, projectId, userId, "read");
  if ("error" in access) return access;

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
  const access = await openProject(prisma, projectId, userId, "edit_projects");
  if ("error" in access) return access;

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

  const access = await openProject(prisma, view.projectId, userId, "edit_projects");
  if ("error" in access) return asMissing(access, "View not found");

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

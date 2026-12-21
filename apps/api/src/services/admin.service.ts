import type { PrismaClient } from "@prisma/client";
import type { AdminUpdateUserInput, AdminUpdateWorkspaceInput } from "@axon/shared-types";
import { isLastAdministrator } from "./installation.service.js";

export async function getStats(prisma: PrismaClient) {
  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);

  const [totalUsers, activeUsers, totalWorkspaces, totalProjects, totalTasks, recentSignups, workspacePlanRows] =
    await Promise.all([
      prisma.user.count(),
      prisma.user.count({ where: { updatedAt: { gte: sevenDaysAgo } } }),
      prisma.workspace.count(),
      prisma.project.count(),
      prisma.task.count(),
      prisma.user.count({ where: { createdAt: { gte: sevenDaysAgo } } }),
      // Demos are on the Pro plan and nobody's customer.
      prisma.workspace.findMany({
        where: { isDemoSandbox: false },
        select: { company: { select: { effectivePlanKey: true } } },
      }),
    ]);

  const workspacesByPlan: Record<string, number> = {};
  for (const row of workspacePlanRows) {
    const key = row.company.effectivePlanKey;
    workspacesByPlan[key] = (workspacesByPlan[key] ?? 0) + 1;
  }

  return {
    data: {
      totalUsers,
      activeUsers,
      totalWorkspaces,
      workspacesByPlan,
      totalProjects,
      totalTasks,
      recentSignups,
    },
  };
}

export async function listUsers(
  prisma: PrismaClient,
  params: { search?: string; limit?: number; offset?: number },
) {
  const limit = params.limit ?? 50;
  const offset = params.offset ?? 0;

  const where = params.search
    ? {
        OR: [
          { email: { contains: params.search, mode: "insensitive" as const } },
          { name: { contains: params.search, mode: "insensitive" as const } },
        ],
      }
    : {};

  const [users, total] = await Promise.all([
    prisma.user.findMany({
      where,
      include: { _count: { select: { memberships: true, createdTasks: true } } },
      orderBy: { createdAt: "desc" },
      take: limit,
      skip: offset,
    }),
    prisma.user.count({ where }),
  ]);

  return { data: users, meta: { total, limit, offset } };
}

export async function updateUser(
  prisma: PrismaClient,
  userId: string,
  data: AdminUpdateUserInput,
) {
  const existing = await prisma.user.findUnique({ where: { id: userId } });
  if (!existing) {
    return { error: "NOT_FOUND" as const, message: "User not found" };
  }

  const updateData: Record<string, unknown> = {};
  if (data.name !== undefined) updateData["name"] = data.name;
  if (data.isSystemAdmin !== undefined) updateData["isSystemAdmin"] = data.isSystemAdmin;

  const endsAdministration = existing.isSystemAdmin && data.isSystemAdmin === false;
  const user = await prisma.$transaction(async (tx) => {
    if (endsAdministration) {
      // Two administrators who remove each other at the same moment must not leave none.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('tellzm:administrators'))`;
      if (await isLastAdministrator(tx, userId)) return null;
    }
    return tx.user.update({
      where: { id: userId },
      data: updateData,
      include: { _count: { select: { memberships: true, createdTasks: true } } },
    });
  });
  if (!user) return { error: "LAST_ADMIN" as const, message: "Cannot remove the last system admin" };

  return { data: user };
}

export async function listWorkspaces(
  prisma: PrismaClient,
  params: { search?: string; plan?: string; limit?: number; offset?: number },
) {
  const limit = params.limit ?? 50;
  const offset = params.offset ?? 0;

  const where: Record<string, unknown> = {};
  if (params.search) {
    where["name"] = { contains: params.search, mode: "insensitive" };
  }
  if (params.plan) {
    where["company"] = { effectivePlanKey: params.plan };
  }

  const [workspaces, total] = await Promise.all([
    prisma.workspace.findMany({
      where,
      include: {
        company: { select: { effectivePlanKey: true } },
        _count: {
          select: { members: true, projects: true, workflows: true, integrations: true },
        },
      },
      orderBy: { createdAt: "desc" },
      take: limit,
      skip: offset,
    }),
    prisma.workspace.count({ where }),
  ]);

  const data = workspaces.map(({ company, ...ws }) => ({
    ...ws,
    plan: company.effectivePlanKey,
  }));

  return { data, meta: { total, limit, offset } };
}

export async function updateWorkspace(
  prisma: PrismaClient,
  workspaceId: string,
  data: AdminUpdateWorkspaceInput,
) {
  const existing = await prisma.workspace.findUnique({ where: { id: workspaceId } });
  if (!existing) {
    return { error: "NOT_FOUND" as const, message: "Workspace not found" };
  }

  const updateData: { name?: string; stripeId?: string | null } = {};
  if (data.name !== undefined) {
    updateData.name = data.name;
  }
  if (data.stripeId !== undefined) {
    updateData.stripeId = data.stripeId;
  }

  const workspace = await prisma.workspace.update({
    where: { id: workspaceId },
    data: updateData,
    include: {
      _count: {
        select: { members: true, projects: true, workflows: true, integrations: true },
      },
    },
  });

  return { data: workspace };
}

export async function getSettings(prisma: PrismaClient) {
  const settings = await prisma.systemSettings.findMany({
    orderBy: { key: "asc" },
  });

  return { data: settings };
}

export async function upsertSetting(
  prisma: PrismaClient,
  key: string,
  value: unknown,
  userId: string,
) {
  const setting = await prisma.systemSettings.upsert({
    where: { key },
    create: { key, value: value as never, updatedBy: userId },
    update: { value: value as never, updatedBy: userId },
  });

  return { data: setting };
}

import type { PrismaClient } from "@prisma/client";

export type ProjectOwnerBackfillOptions = {
  dryRun?: boolean;
};

export type ProjectOwnerBackfillUpdated = {
  projectId: string;
  workspaceId: string;
  ownerUserId: string;
  sourceRole: "OWNER" | "ADMIN";
};

export type ProjectOwnerBackfillSkipped = {
  projectId: string;
  workspaceId: string;
  reason: string;
};

export type ProjectOwnerBackfillReport = {
  dryRun: boolean;
  scanned: number;
  updated: ProjectOwnerBackfillUpdated[];
  skipped: ProjectOwnerBackfillSkipped[];
};

/**
 * Spec 078 T221(a) — backfill an OWNER-role ProjectMember for every existing
 * non-deleted project (in a non-deleted workspace) that currently has no
 * OWNER-role ProjectMember.
 *
 * `Project` has no `createdById` column, so the earliest active workspace
 * OWNER (falling back to the earliest active workspace ADMIN) is assigned as
 * the project's OWNER member. Idempotent: projects that already hold an OWNER
 * ProjectMember are never modified.
 */
export async function backfillProjectOwners(
  prisma: PrismaClient,
  options: ProjectOwnerBackfillOptions = {},
): Promise<ProjectOwnerBackfillReport> {
  const dryRun = options.dryRun ?? false;

  const projects = await prisma.project.findMany({
    where: {
      deletedAt: null,
      workspace: { deletedAt: null },
      members: { none: { role: "OWNER" } },
    },
    select: {
      id: true,
      workspaceId: true,
    },
    orderBy: { createdAt: "asc" },
  });

  const ownerCache = new Map<string, { userId: string; sourceRole: "OWNER" | "ADMIN" } | null>();

  async function resolveWorkspaceOwner(
    workspaceId: string,
  ): Promise<{ userId: string; sourceRole: "OWNER" | "ADMIN" } | null> {
    if (ownerCache.has(workspaceId)) {
      return ownerCache.get(workspaceId) ?? null;
    }

    const wsOwner = await prisma.workspaceMember.findFirst({
      where: {
        workspaceId,
        role: "OWNER",
        isActive: true,
        user: { deletedAt: null },
      },
      orderBy: { joinedAt: "asc" },
      select: { userId: true },
    });
    if (wsOwner) {
      const hit = { userId: wsOwner.userId, sourceRole: "OWNER" as const };
      ownerCache.set(workspaceId, hit);
      return hit;
    }

    const wsAdmin = await prisma.workspaceMember.findFirst({
      where: {
        workspaceId,
        role: "ADMIN",
        isActive: true,
        user: { deletedAt: null },
      },
      orderBy: { joinedAt: "asc" },
      select: { userId: true },
    });
    if (wsAdmin) {
      const hit = { userId: wsAdmin.userId, sourceRole: "ADMIN" as const };
      ownerCache.set(workspaceId, hit);
      return hit;
    }

    ownerCache.set(workspaceId, null);
    return null;
  }

  const updated: ProjectOwnerBackfillUpdated[] = [];
  const skipped: ProjectOwnerBackfillSkipped[] = [];

  for (const project of projects) {
    const owner = await resolveWorkspaceOwner(project.workspaceId);
    if (!owner) {
      skipped.push({
        projectId: project.id,
        workspaceId: project.workspaceId,
        reason: "no_active_workspace_owner_or_admin",
      });
      continue;
    }

    if (!dryRun) {
      await prisma.projectMember.upsert({
        where: { projectId_userId: { projectId: project.id, userId: owner.userId } },
        create: { projectId: project.id, userId: owner.userId, role: "OWNER" },
        update: { role: "OWNER" },
      });
    }

    updated.push({
      projectId: project.id,
      workspaceId: project.workspaceId,
      ownerUserId: owner.userId,
      sourceRole: owner.sourceRole,
    });
  }

  return {
    dryRun,
    scanned: projects.length,
    updated,
    skipped,
  };
}

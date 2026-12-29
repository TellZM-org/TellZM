import type { Prisma, PrismaClient } from "@prisma/client";
import { mayWork, type DeletedItemDTO } from "@axon/shared-types";
import { isServiceError } from "../lib/service-result.js";
import { daysUntilPurge, readPurgeCutOver } from "../lib/soft-delete-retention.js";
import { refuseWithoutRight } from "./administrators.js";
import { checkPageAccess } from "./page/page-permission.service.js";
import { restorePage } from "./page/page.service.js";
import { getPageAccess, getProjectAccess, getWorkPerson, pageWhere, projectWhere, taskWhere } from "./project-access/index.js";
import { getVisiblePeople, withoutAddress } from "./visible-people.service.js";

/** A page deleted with the page above it comes back with that one: on its own it would stand nowhere. */
const WITHOUT_ITS_PARENT = { OR: [{ parentPageId: null }, { parentPage: { deletedAt: null } }] };

/** What the bin may show of a workspace: open projects, also those that lie in the bin themselves (spec 086). */
async function openInBin(prisma: PrismaClient, userId: string, workspaceId: string) {
  const [projects, pages] = await Promise.all([
    getProjectAccess(prisma, userId, workspaceId, { withDeleted: true }),
    getPageAccess(prisma, userId, workspaceId),
  ]);
  return {
    tasks: (own: Prisma.TaskWhereInput) => taskWhere(projects, { assigned: false }, { deletedAt: { not: null } }, own),
    projects: (own: Prisma.ProjectWhereInput) => projectWhere(projects, { deletedAt: { not: null } }, own),
    pages: (own: Prisma.PageWhereInput) => pageWhere(pages, { deletedAt: { not: null } }, WITHOUT_ITS_PARENT, own),
  };
}

type ListedItem = Omit<DeletedItemDTO, "mayRestore"> & { creatorId?: string };

/** Bringing a task or project back needs the right to delete it, as in `restoreEntity` (spec 088). */
async function withMayRestore(prisma: PrismaClient, userId: string, items: ListedItem[]): Promise<DeletedItemDTO[]> {
  const personIn = async (kind: string, right: "delete_tasks" | "delete_projects") => {
    const ids = [...new Set(items.filter((item) => item.entityType === kind).map((item) => item.workspaceId))];
    return new Map(await Promise.all(ids.map(async (id) => [id, await getWorkPerson(prisma, userId, id, right)] as const)));
  };
  const [forTasks, forProjects] = [await personIn("task", "delete_tasks"), await personIn("project", "delete_projects")];
  const owners = await prisma.projectMember.findMany({
    where: { projectId: { in: items.filter((item) => item.entityType === "project").map((item) => item.id) }, role: "OWNER" },
    select: { projectId: true, userId: true },
  });
  return items.map(({ creatorId, ...item }) => {
    if (item.entityType === "task") {
      const person = forTasks.get(item.workspaceId);
      return { ...item, mayRestore: person != null && mayWork(person, "delete_tasks", [creatorId]) };
    }
    if (item.entityType === "project") {
      const person = forProjects.get(item.workspaceId);
      const ofIt = owners.filter((owner) => owner.projectId === item.id).map((owner) => owner.userId);
      return { ...item, mayRestore: person != null && mayWork(person, "delete_projects", ofIt) };
    }
    return { ...item, mayRestore: true };
  });
}

type Filters = {
  type?: string;
  search?: string;
  limit?: number;
  offset?: number;
};

export async function listMyDeletedItems(
  prisma: PrismaClient,
  userId: string,
  filters: Filters = {},
): Promise<{ data: { items: DeletedItemDTO[]; total: number } }> {
  const items: ListedItem[] = [];
  const cutOver = await readPurgeCutOver(prisma);
  const limit = filters.limit ?? 50;
  const offset = filters.offset ?? 0;
  const search = filters.search?.toLowerCase();

  // Only rows from workspaces where the caller is STILL an active member are
  // listed (spec 078 R5): a deactivated member, or a member of a soft-deleted
  // workspace, sees nothing from it.
  const memberships = await prisma.workspaceMember.findMany({
    where: { userId, isActive: true, workspace: { deletedAt: null } },
    select: { workspaceId: true },
  });
  const workspaceIds = memberships.map((m) => m.workspaceId);
  const open = await Promise.all(workspaceIds.map((workspaceId) => openInBin(prisma, userId, workspaceId)));

  // Query each entity type for items deleted by this user
  const typeFilter = filters.type;

  if (!typeFilter || typeFilter === "task") {
    const tasks = await prisma.task.findMany({
      where: {
        OR: open.map((bin) =>
          bin.tasks({
            deletedById: userId,
            ...(search ? { title: { contains: search, mode: "insensitive" as const } } : {}),
          }),
        ),
      },
      select: {
        id: true, title: true, deletedAt: true, workspaceId: true, creatorId: true,
        project: { select: { id: true, name: true, workspace: { select: { name: true } } } },
      },
      orderBy: { deletedAt: "desc" },
      take: limit,
    });
    for (const t of tasks) {
      items.push({
        id: t.id, entityType: "task", title: t.title, creatorId: t.creatorId,
        workspaceId: t.workspaceId, workspaceName: t.project.workspace.name,
        deletedAt: t.deletedAt!.toISOString(), daysUntilPurge: daysUntilPurge(t.deletedAt!, cutOver),
        parentInfo: { id: t.project.id, title: t.project.name, entityType: "project" },
      });
    }
  }

  if (!typeFilter || typeFilter === "project") {
    const projects = await prisma.project.findMany({
      where: {
        OR: open.map((bin) =>
          bin.projects({
            deletedById: userId,
            ...(search ? { name: { contains: search, mode: "insensitive" as const } } : {}),
          }),
        ),
      },
      select: {
        id: true, name: true, deletedAt: true, workspaceId: true,
        workspace: { select: { name: true } },
      },
      orderBy: { deletedAt: "desc" },
      take: limit,
    });
    for (const p of projects) {
      items.push({
        id: p.id, entityType: "project", title: p.name,
        workspaceId: p.workspaceId, workspaceName: p.workspace.name,
        deletedAt: p.deletedAt!.toISOString(), daysUntilPurge: daysUntilPurge(p.deletedAt!, cutOver),
      });
    }
  }

  if (!typeFilter || typeFilter === "routine") {
    const routines = await prisma.routine.findMany({
      where: {
        deletedById: userId,
        deletedAt: { not: null },
        workspaceId: { in: workspaceIds },
        ...(search ? { name: { contains: search, mode: "insensitive" as const } } : {}),
      },
      select: {
        id: true, name: true, deletedAt: true, workspaceId: true,
        workspace: { select: { name: true } },
      },
      orderBy: { deletedAt: "desc" },
      take: limit,
    });
    for (const r of routines) {
      items.push({
        id: r.id, entityType: "routine", title: r.name,
        workspaceId: r.workspaceId, workspaceName: r.workspace.name,
        deletedAt: r.deletedAt!.toISOString(), daysUntilPurge: daysUntilPurge(r.deletedAt!, cutOver),
      });
    }
  }

  if (!typeFilter || typeFilter === "page") {
    const pages = await prisma.page.findMany({
      where: {
        OR: open.map((bin) =>
          bin.pages({
            deletedById: userId,
            ...(search ? { title: { contains: search, mode: "insensitive" as const } } : {}),
          }),
        ),
      },
      select: {
        id: true, title: true, deletedAt: true, workspaceId: true,
        workspace: { select: { name: true } },
      },
      orderBy: { deletedAt: "desc" },
      take: limit,
    });
    for (const p of pages) {
      items.push({
        id: p.id, entityType: "page", title: p.title || "Untitled",
        workspaceId: p.workspaceId, workspaceName: p.workspace.name,
        deletedAt: p.deletedAt!.toISOString(), daysUntilPurge: daysUntilPurge(p.deletedAt!, cutOver),
      });
    }
  }

  if (!typeFilter || typeFilter === "report") {
    const reports = await prisma.report.findMany({
      where: {
        deletedById: userId,
        deletedAt: { not: null },
        workspaceId: { in: workspaceIds },
        ...(search ? { name: { contains: search, mode: "insensitive" as const } } : {}),
      },
      select: {
        id: true, name: true, deletedAt: true, workspaceId: true,
        workspace: { select: { name: true } },
      },
      orderBy: { deletedAt: "desc" },
      take: limit,
    });
    for (const rp of reports) {
      items.push({
        id: rp.id, entityType: "report", title: rp.name,
        workspaceId: rp.workspaceId, workspaceName: rp.workspace.name,
        deletedAt: rp.deletedAt!.toISOString(), daysUntilPurge: daysUntilPurge(rp.deletedAt!, cutOver),
      });
    }
  }

  // Sort all by deletedAt desc, then paginate
  items.sort((a, b) => new Date(b.deletedAt).getTime() - new Date(a.deletedAt).getTime());
  const total = items.length;
  const paged = items.slice(offset, offset + limit);

  return { data: { items: await withMayRestore(prisma, userId, paged), total } };
}

export async function listWorkspaceDeletedItems(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  filters: Filters = {},
): Promise<{ error: string; message: string } | { data: { items: DeletedItemDTO[]; total: number } }> {
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
  if (!member) return { error: "FORBIDDEN", message: "Not a workspace member" };
  const refused = await refuseWithoutRight(prisma, { workspaceId, userId }, "manage_deleted_items");
  if (refused) return refused;
  const open = await openInBin(prisma, userId, workspaceId);

  const items: ListedItem[] = [];
  const cutOver = await readPurgeCutOver(prisma);
  const limit = filters.limit ?? 50;
  const search = filters.search?.toLowerCase();
  const typeFilter = filters.type;

  if (!typeFilter || typeFilter === "task") {
    const tasks = await prisma.task.findMany({
      where: open.tasks({
        ...(search ? { title: { contains: search, mode: "insensitive" as const } } : {}),
      }),
      select: {
        id: true, title: true, deletedAt: true, workspaceId: true, creatorId: true,
        deletedBy: { select: { id: true, name: true, email: true } },
        creator: { select: { id: true, name: true, email: true } },
        project: { select: { id: true, name: true, workspace: { select: { name: true } } } },
      },
      orderBy: { deletedAt: "desc" },
      take: limit,
    });
    for (const t of tasks) {
      items.push({
        id: t.id, entityType: "task", title: t.title, creatorId: t.creatorId,
        workspaceId: t.workspaceId, workspaceName: t.project.workspace.name,
        deletedAt: t.deletedAt!.toISOString(), daysUntilPurge: daysUntilPurge(t.deletedAt!, cutOver),
        deletedBy: t.deletedBy, createdBy: t.creator,
        parentInfo: { id: t.project.id, title: t.project.name, entityType: "project" },
      });
    }
  }

  if (!typeFilter || typeFilter === "project") {
    const projects = await prisma.project.findMany({
      where: open.projects({
        ...(search ? { name: { contains: search, mode: "insensitive" as const } } : {}),
      }),
      select: {
        id: true, name: true, deletedAt: true, workspaceId: true,
        deletedBy: { select: { id: true, name: true, email: true } },
        workspace: { select: { name: true } },
      },
      orderBy: { deletedAt: "desc" },
      take: limit,
    });
    for (const p of projects) {
      items.push({
        id: p.id, entityType: "project", title: p.name,
        workspaceId: p.workspaceId, workspaceName: p.workspace.name,
        deletedAt: p.deletedAt!.toISOString(), daysUntilPurge: daysUntilPurge(p.deletedAt!, cutOver),
        deletedBy: p.deletedBy,
      });
    }
  }

  if (!typeFilter || typeFilter === "routine") {
    const routines = await prisma.routine.findMany({
      where: {
        workspaceId,
        deletedAt: { not: null },
        ...(search ? { name: { contains: search, mode: "insensitive" as const } } : {}),
      },
      select: {
        id: true, name: true, deletedAt: true, workspaceId: true,
        deletedBy: { select: { id: true, name: true, email: true } },
        workspace: { select: { name: true } },
      },
      orderBy: { deletedAt: "desc" },
      take: limit,
    });
    for (const r of routines) {
      items.push({
        id: r.id, entityType: "routine", title: r.name,
        workspaceId: r.workspaceId, workspaceName: r.workspace.name,
        deletedAt: r.deletedAt!.toISOString(), daysUntilPurge: daysUntilPurge(r.deletedAt!, cutOver),
        deletedBy: r.deletedBy,
      });
    }
  }

  if (!typeFilter || typeFilter === "report") {
    const reports = await prisma.report.findMany({
      where: {
        workspaceId,
        deletedAt: { not: null },
        ...(search ? { name: { contains: search, mode: "insensitive" as const } } : {}),
      },
      select: {
        id: true, name: true, deletedAt: true, workspaceId: true,
        deletedBy: { select: { id: true, name: true, email: true } },
        workspace: { select: { name: true } },
      },
      orderBy: { deletedAt: "desc" },
      take: limit,
    });
    for (const rp of reports) {
      items.push({
        id: rp.id, entityType: "report", title: rp.name,
        workspaceId: rp.workspaceId, workspaceName: rp.workspace.name,
        deletedAt: rp.deletedAt!.toISOString(), daysUntilPurge: daysUntilPurge(rp.deletedAt!, cutOver),
        deletedBy: rp.deletedBy,
      });
    }
  }

  if (!typeFilter || typeFilter === "page") {
    const pages = await prisma.page.findMany({
      where: open.pages({
        ...(search ? { title: { contains: search, mode: "insensitive" as const } } : {}),
      }),
      select: {
        id: true, title: true, deletedAt: true, workspaceId: true,
        deletedBy: { select: { id: true, name: true, email: true } },
        workspace: { select: { name: true } },
      },
      orderBy: { deletedAt: "desc" },
      take: limit,
    });
    for (const pg of pages) {
      items.push({
        id: pg.id, entityType: "page", title: pg.title || "Untitled",
        workspaceId: pg.workspaceId, workspaceName: pg.workspace.name,
        deletedAt: pg.deletedAt!.toISOString(), daysUntilPurge: daysUntilPurge(pg.deletedAt!, cutOver),
        deletedBy: pg.deletedBy,
      });
    }
  }

  // Sort + paginate
  items.sort((a, b) => new Date(b.deletedAt).getTime() - new Date(a.deletedAt).getTime());
  const total = items.length;
  const offset = filters.offset ?? 0;
  const visible = await getVisiblePeople(prisma, userId, workspaceId);
  const paged = items.slice(offset, offset + limit).map((item) => ({
    ...item,
    ...(item.deletedBy ? { deletedBy: withoutAddress(visible, item.deletedBy) } : {}),
    ...(item.createdBy ? { createdBy: withoutAddress(visible, item.createdBy) } : {}),
  }));

  return { data: { items: await withMayRestore(prisma, userId, paged), total } };
}

export async function restoreDeletedPage(
  prisma: PrismaClient,
  pageId: string,
  userId: string,
): Promise<{ error: string; message: string } | { data: { restored: true; entityType: string; id: string } }> {
  const page = await prisma.page.findFirst({
    where: { id: pageId, deletedAt: { not: null } },
    select: { id: true, deletedAt: true, deletedById: true, workspaceId: true },
  });
  if (!page?.deletedAt) return { error: "NOT_FOUND", message: "Item not found or not deleted" };

  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: page.workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
      user: { deletedAt: null },
    },
  });
  if (!member || !(await checkPageAccess(prisma, pageId, userId, "view", { allowDeleted: true }))) {
    return { error: "NOT_FOUND", message: "Item not found or not deleted" };
  }
  if (member.role === "GUEST") return { error: "FORBIDDEN", message: "Insufficient permissions" };

  if (page.deletedById !== userId) {
    const refused = await refuseWithoutRight(prisma, { workspaceId: page.workspaceId, userId }, "manage_deleted_items");
    if (refused) return refused;
  }
  if (!(await checkPageAccess(prisma, pageId, userId, "edit", { allowDeleted: true }))) {
    return { error: "FORBIDDEN", message: "You need the right to edit this page to restore it" };
  }

  const restored = await restorePage(prisma, pageId, userId);
  if (isServiceError(restored)) {
    return { error: restored.error, message: restored.message };
  }

  return { data: { restored: true, entityType: "Page", id: pageId } };
}

import type { Notification, Prisma, PrismaClient } from "@prisma/client";
import { whoCanReadPage } from "./page/page-permission.service.js";
import { canOpen, getPageAccess, getProjectAccess, pageWhere, whoCanOpen } from "./project-access/index.js";

// What a notification or an email is about, and who may be told (spec 086, R8). Asked when it is made, again before an
// email is sent, and again whenever the person reads their list: access can be gone by then.

/**
 * Required for every notification, so that nobody forgets it. Without project and task: open to every active member.
 * `null` says that it is not about anything in a workspace that could be closed to the person (an invoice, the own
 * account, a notice to whoever runs something); the guard test lists these places.
 */
export type NotificationAbout =
  | { workspaceId: string; projectId?: string | null; taskId?: string | null }
  | { pageId: string }
  | null;

/** Which of these people can open what the message is about. */
export async function whoMayBeTold(
  prisma: PrismaClient,
  userIds: readonly string[],
  about: NotificationAbout,
): Promise<Set<string>> {
  if (about === null) return new Set(userIds);
  if ("pageId" in about) return whoCanReadPage(prisma, about.pageId, userIds);
  return whoCanOpen(prisma, about.workspaceId, userIds, about);
}

type AboutColumns = Pick<Notification, "workspaceId" | "projectId" | "taskId">;

/** The same for the row. A page has no column of its own: its id is in `data`, where the link needs it anyway. */
export async function storedAbout(
  prisma: PrismaClient,
  about: NotificationAbout,
  data: Prisma.InputJsonObject | undefined,
): Promise<AboutColumns & { data?: Prisma.InputJsonObject }> {
  const withData = data === undefined ? {} : { data };
  if (about === null) return { workspaceId: null, projectId: null, taskId: null, ...withData };
  if ("pageId" in about) {
    const page = await prisma.page.findUnique({ where: { id: about.pageId }, select: { workspaceId: true, projectId: true } });
    return {
      workspaceId: page?.workspaceId ?? null,
      projectId: page?.projectId ?? null,
      taskId: null,
      data: { ...data, pageId: about.pageId },
    };
  }
  const { workspaceId, taskId = null } = about;
  let { projectId = null } = about;
  // Asked when the task is deleted for good.
  if (taskId !== null && projectId === null) {
    projectId = (await prisma.task.findUnique({ where: { id: taskId }, select: { projectId: true } }))?.projectId ?? null;
  }
  return { workspaceId, projectId, taskId, ...withData };
}

const CLOSED_TITLE = "About a project you cannot open";

export type SeenNotification = Notification & { closed?: true };

function pageIdsOf(data: Prisma.JsonValue): string[] {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return [];
  const { pageId, pageIds } = data;
  return [pageId, ...(Array.isArray(pageIds) ? pageIds : [])].filter((id): id is string => typeof id === "string");
}

/** Entries of one person as they may read them now. One about something closed stays, without its text and its link. */
export async function asSeenBy(prisma: PrismaClient, userId: string, rows: readonly Notification[]): Promise<SeenNotification[]> {
  const pageIds = [...new Set(rows.flatMap((row) => pageIdsOf(row.data)))];
  const taskIds = rows.flatMap((row) => row.taskId ?? []);
  const [pages, tasks] = await Promise.all([
    pageIds.length === 0 ? [] : prisma.page.findMany({ where: { id: { in: pageIds } }, select: { id: true, workspaceId: true } }),
    taskIds.length === 0 ? [] : prisma.task.findMany({ where: { id: { in: taskIds } }, select: { id: true, projectId: true } }),
  ]);

  const readable = new Set<string>();
  for (const workspaceId of new Set(pages.map((page) => page.workspaceId))) {
    const access = await getPageAccess(prisma, userId, workspaceId);
    const open = await prisma.page.findMany({ where: pageWhere(access, { id: { in: pageIds } }), select: { id: true } });
    for (const page of open) readable.add(page.id);
  }
  const existing = new Set(pages.map((page) => page.id));

  const accesses = new Map<string, Awaited<ReturnType<typeof getProjectAccess>>>();
  for (const { workspaceId, projectId, taskId } of rows) {
    if (workspaceId === null || accesses.has(workspaceId) || (projectId === null && taskId === null)) continue;
    accesses.set(workspaceId, await getProjectAccess(prisma, userId, workspaceId, { withDeleted: true }));
  }
  const projectOfTask = new Map(tasks.map((task) => [task.id, task.projectId]));

  function isClosed(row: Notification): boolean {
    const pagesOfRow = pageIdsOf(row.data).filter((id) => existing.has(id));
    if (pagesOfRow.length > 0) return !pagesOfRow.every((id) => readable.has(id));
    const access = row.workspaceId === null ? undefined : accesses.get(row.workspaceId);
    if (access === undefined) return false;
    // A task that was moved belongs to its project of today.
    const projectId = (row.taskId === null ? undefined : projectOfTask.get(row.taskId)) ?? row.projectId;
    return !canOpen(access, { projectId, taskId: row.taskId });
  }

  return rows.map((row) =>
    isClosed(row)
      ? { ...row, title: CLOSED_TITLE, body: null, data: null, workspaceId: null, projectId: null, taskId: null, closed: true }
      : row,
  );
}

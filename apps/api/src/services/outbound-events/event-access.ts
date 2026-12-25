import type { PrismaClient, WebhookDelivery } from "@prisma/client";
import { whoCanReadPage } from "../page/page-permission.service.js";
import { canOpen, getPageAccess, getProjectAccess, pageWhere, whoCanOpen } from "../project-access/index.js";

// Who may read what a subscription sends (spec 086, R17): the person who made the subscription when an event happens and
// before each delivery, and the reader of the delivery log.

type EventAbout = { projectId?: string; taskId?: string; pageId?: string };

function textIn(data: unknown, key: string): string | undefined {
  if (typeof data !== "object" || data === null || !(key in data)) return undefined;
  const value: unknown = (data as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

/**
 * What an event is about, from the data it carries. Null: it cannot be told, so nobody is known to be able to open it.
 * A new event type says here what it is about; until then nothing is sent for it.
 */
function aboutEvent(eventType: string, data: unknown): EventAbout | null {
  switch (eventType) {
    case "task.created":
    case "task.updated":
    case "task.completed":
    case "task.deleted": {
      const taskId = textIn(data, "id");
      return taskId === undefined ? null : { taskId, projectId: textIn(data, "projectId") };
    }
    case "project.created": {
      const projectId = textIn(data, "id");
      return projectId === undefined ? null : { projectId };
    }
    case "page.published":
    case "comment.added": {
      const pageId = textIn(data, "pageId");
      return pageId === undefined ? null : { pageId };
    }
    // Not content of a project.
    case "form.submitted":
    case "record.upserted":
    case "calendar.event.created":
      return {};
    default:
      return null;
  }
}

/** Which of these people can open what an event is about. Only active members of the workspace. */
export async function whoCanReadEvent(
  prisma: PrismaClient,
  workspaceId: string,
  userIds: readonly string[],
  eventType: string,
  data: unknown,
): Promise<Set<string>> {
  const about = aboutEvent(eventType, data);
  if (about === null || userIds.length === 0) return new Set();
  if (about.pageId !== undefined) return whoCanReadPage(prisma, about.pageId, userIds);
  return whoCanOpen(prisma, workspaceId, userIds, about);
}

export type VisibleDelivery = Omit<WebhookDelivery, "payload"> & {
  payload: WebhookDelivery["payload"] | null;
  /** The reader cannot open what was sent: the attempt stands in the log without the content and the answer. */
  contentHidden?: true;
};

function hidden(row: WebhookDelivery): VisibleDelivery {
  return { ...row, payload: null, response: null, contentHidden: true };
}

/**
 * The deliveries of an outbound endpoint as one person may see them. What a workflow sent to its endpoint is text its
 * editor wrote, with nothing that tells the project: only people who see every project read it.
 */
export async function visibleDeliveries(
  prisma: PrismaClient,
  reader: { userId: string; workspaceId: string },
  rows: readonly WebhookDelivery[],
): Promise<VisibleDelivery[]> {
  const access = await getProjectAccess(prisma, reader.userId, reader.workspaceId);
  if (access.all) return [...rows];

  const abouts = rows.map((row) => {
    const sent = typeof row.payload === "object" && row.payload !== null && "data" in row.payload ? row.payload["data"] : undefined;
    return aboutEvent(row.event, sent);
  });
  const taskIds = abouts.flatMap((about) => about?.taskId ?? []);
  const pageIds = abouts.flatMap((about) => about?.pageId ?? []);
  // The task may have moved since it was sent.
  const tasks = await prisma.task.findMany({ where: { id: { in: taskIds } }, select: { id: true, projectId: true } });
  const projectOf = new Map(tasks.map((task) => [task.id, task.projectId]));
  const pages =
    pageIds.length === 0
      ? []
      : await prisma.page.findMany({
          where: pageWhere(await getPageAccess(prisma, reader.userId, reader.workspaceId), { id: { in: pageIds } }),
          select: { id: true },
        });
  const openPages = new Set(pages.map((page) => page.id));

  return rows.map((row, index) => {
    const about = abouts[index] ?? null;
    if (about === null) return hidden(row);
    if (about.pageId !== undefined) return openPages.has(about.pageId) ? row : hidden(row);
    const { taskId, projectId } = about;
    const now = taskId === undefined ? projectId : (projectOf.get(taskId) ?? projectId);
    return canOpen(access, { taskId, projectId: now }) ? row : hidden(row);
  });
}

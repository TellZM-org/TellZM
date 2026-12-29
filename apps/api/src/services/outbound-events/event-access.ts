import type { PrismaClient, WebhookDelivery } from "@prisma/client";
import { hasCapability, hasCapabilityAtScope } from "../permission-resolver.service.js";
import { getProjectAccess } from "../project-access/index.js";
import { whoMayBeTold } from "../notification-about.js";
import { aboutItem, itemOpens, openItems, textIn, type Item } from "../workflow/item-access.js";

// Who may read what a subscription sends (spec 086, R17): the person who made the subscription when an event happens and
// before each delivery, and the reader of the delivery log.

/**
 * What an event is about, from the data it carries. Null: it cannot be told, so nobody is known to be able to open it.
 * A new event type says here what it is about; until then nothing is sent for it.
 */
function itemOfEvent(eventType: string, data: unknown): Item | null {
  const at = (kind: string, id: string | undefined) => (id === undefined ? null : { kind, id });
  // The form, the table or the calendar decides; the answer, the record or the entry can be gone by the time of a retry.
  const inPlace = (kind: string, sourceId: string | undefined) => (sourceId === undefined ? null : { kind, id: null, sourceId });
  switch (eventType) {
    case "task.created":
    case "task.updated":
    case "task.completed":
    case "task.deleted": {
      const task = at("task", textIn(data, "id"));
      return task === null ? null : { ...task, projectId: textIn(data, "projectId") };
    }
    case "project.created":
      return at("project", textIn(data, "id"));
    case "page.published":
    case "comment.added":
      return at("page", textIn(data, "pageId"));
    case "form.submitted":
      return inPlace("submission", textIn(data, "formId"));
    case "record.upserted":
      return inPlace("record", textIn(data, "tableId"));
    case "calendar.event.created":
      return inPlace("event", textIn(data, "subCalendarId"));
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
  const item = itemOfEvent(eventType, data);
  if (item === null || userIds.length === 0) return new Set();
  const { kind, id, projectId = null } = item;
  if (kind === "task" || kind === "project" || kind === "page") {
    return whoMayBeTold(prisma, userIds, aboutItem({ workspaceId, projectId, item: { kind, id } }));
  }
  const people = [...new Set(userIds)];
  const open = await Promise.all(people.map((userId) => itemOpens(prisma, userId, workspaceId, item)));
  return new Set(people.filter((_, index) => open[index]));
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
 * Whether somebody may read what workflows sent: text their editors wrote, which does not say where it comes from. It can
 * hold anything a workflow can read, so only somebody who may read all of that sees it.
 */
async function readsWorkflowTexts(prisma: PrismaClient, { userId, workspaceId }: { userId: string; workspaceId: string }): Promise<boolean> {
  return (
    (await getProjectAccess(prisma, userId, workspaceId)).all &&
    (await hasCapability(prisma, userId, workspaceId, "manage_integrations")) &&
    (await hasCapabilityAtScope(prisma, userId, workspaceId, "manage_form_submissions", "workspace"))
  );
}

/** The deliveries of an outbound endpoint as one person may see them: each by what it is about. */
export async function visibleDeliveries(
  prisma: PrismaClient,
  reader: { userId: string; workspaceId: string },
  rows: readonly WebhookDelivery[],
): Promise<VisibleDelivery[]> {
  const items = rows.map((row) => {
    const sent = typeof row.payload === "object" && row.payload !== null && "data" in row.payload ? row.payload["data"] : undefined;
    return itemOfEvent(row.event, sent);
  });
  const [open, texts] = await Promise.all([
    openItems(prisma, reader.userId, reader.workspaceId, items.filter((item) => item !== null)),
    items.includes(null) ? readsWorkflowTexts(prisma, reader) : false,
  ]);
  return rows.map((row, index) => {
    const item = items[index] ?? null;
    return (item === null ? texts : open.has(item)) ? row : hidden(row);
  });
}

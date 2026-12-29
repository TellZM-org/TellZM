/**
 * Notifications for space posts.
 *
 * Fires on three events, each routed through the centralized dispatcher so a
 * workspace admin decides which channels (in-app, email, …) actually deliver:
 *
 *   - post created  → everyone assigned on it            (`space_entry_assigned`)
 *   - post updated  → newly-assigned users get "assigned"; everyone else
 *                     already involved gets "updated"    (`space_entry_updated`)
 *   - comment added → mentioned users get "mention"; everyone else involved
 *                     gets "comment"        (`space_mention` / `space_comment_added`)
 *
 * "Involved" = assignees (any `user`-type field on the entry) + the author +
 * anyone following the entry. The actor is never notified about their own
 * action, and a user only ever gets the single most specific notification for
 * one event (mention > assigned > comment/update).
 *
 * Every recipient is re-checked for viewer access to the space — an assignee
 * who has since lost access is silently dropped rather than emailed a link
 * they cannot open.
 */

import type { PrismaClient } from "@prisma/client";
import type { BaseField, FieldValue } from "@axon/shared-types";
import { dispatchNotification } from "../notification-dispatcher.service.js";
import { checkSpaceAccess } from "./space-role.service.js";
import { appUrl } from "../../lib/public-urls.js";
import { PERSON } from "../../lib/person-select.js";

type EntryContext = {
  spaceId: string;
  spaceName: string;
  workspaceId: string;
  workspaceSlug: string;
  entryId: string;
  title: string;
  fields: Array<Pick<BaseField, "id" | "name" | "type" | "isPrimary">>;
  values: Record<string, FieldValue>;
  createdById: string;
  url: string;
};

function buildEntryUrl(workspaceSlug: string, spaceId: string, entryId: string): string {
  // Matches the client route: the space page reads the selected entry from
  // the `entry` query param (see useEntryUrlParam).
  return `${appUrl()}/${workspaceSlug}/spaces/${spaceId}?entry=${entryId}`;
}

/** Pull the user ids referenced by every `user`-type field on an entry. */
export function assigneeIdsFrom(
  fields: Array<Pick<BaseField, "id" | "type">>,
  values: Record<string, FieldValue> | null | undefined,
): string[] {
  if (!values) return [];
  const out = new Set<string>();
  for (const f of fields) {
    if (f.type !== "user") continue;
    const v = values[f.id];
    if (!v) continue;
    // A user cell is `{ userId }`; tolerate a bare id string and a list of
    // either, so multi-assignee cells written by MCP tools still resolve.
    for (const item of Array.isArray(v) ? v : [v]) {
      if (typeof item === "string" && item) out.add(item);
      else if (
        typeof item === "object" &&
        item !== null &&
        "userId" in item &&
        typeof (item as { userId: unknown }).userId === "string"
      ) {
        out.add((item as { userId: string }).userId);
      }
    }
  }
  return Array.from(out);
}

/** Load everything the notifiers need, or null when the entry/space is gone. */
async function loadEntryContext(
  prisma: PrismaClient,
  spaceId: string,
  entryId: string,
): Promise<EntryContext | null> {
  const [space, entry] = await Promise.all([
    prisma.space.findFirst({
      where: { id: spaceId, deletedAt: null },
      select: {
        id: true,
        name: true,
        workspaceId: true,
        workspace: { select: { slug: true } },
      },
    }),
    prisma.baseRecord.findFirst({
      where: { id: entryId, deletedAt: null },
      select: {
        id: true,
        createdById: true,
        values: true,
        table: {
          select: {
            fields: {
              where: { deletedAt: null },
              select: { id: true, name: true, type: true, isPrimary: true },
            },
          },
        },
      },
    }),
  ]);
  if (!space || !entry) return null;

  const fields = entry.table.fields as EntryContext["fields"];
  const values = (entry.values ?? {}) as Record<string, FieldValue>;
  const primary = fields.find((f) => f.isPrimary);
  const rawTitle = primary ? values[primary.id] : null;
  const title = typeof rawTitle === "string" && rawTitle.trim() ? rawTitle.trim() : "Untitled post";

  return {
    spaceId: space.id,
    spaceName: space.name,
    workspaceId: space.workspaceId,
    workspaceSlug: space.workspace.slug,
    entryId: entry.id,
    title,
    fields,
    values,
    createdById: entry.createdById,
    url: buildEntryUrl(space.workspace.slug, space.id, entry.id),
  };
}

async function followerIds(prisma: PrismaClient, entryId: string): Promise<string[]> {
  const rows = await prisma.spaceFollow.findMany({
    where: { entryId },
    select: { userId: true },
  });
  return rows.map((r) => r.userId);
}

/** Minutes an "updated" notification suppresses further ones for the same
 *  reader + post. The entry panel commits one PATCH per field, so without
 *  this a three-field edit would land as three emails. */
const UPDATE_QUIET_MINUTES = 10;

/**
 * Users who already heard about a recent change to this post. Read off the
 * in-app Notification rows, which the dispatcher writes for every recipient
 * whose workspace keeps the in_app channel on for the type.
 */
async function recentlyToldAboutUpdate(
  prisma: PrismaClient,
  entryId: string,
): Promise<Set<string>> {
  const since = new Date(Date.now() - UPDATE_QUIET_MINUTES * 60_000);
  try {
    const rows = await prisma.notification.findMany({
      where: {
        type: "space_entry_updated",
        createdAt: { gte: since },
        data: { path: ["entryId"], equals: entryId },
      },
      select: { userId: true },
    });
    return new Set(rows.map((r) => r.userId));
  } catch {
    // A JSON-path query failure must not cost anyone their notification.
    return new Set();
  }
}

async function actorName(prisma: PrismaClient, userId: string): Promise<string> {
  const u = await prisma.user.findUnique({
    where: { id: userId },
    select: PERSON,
  });
  return u?.name ?? "Someone";
}

/**
 * Send one notification per recipient, dropping the actor, duplicates, and
 * anyone without viewer access. Buckets are consumed in order, so a user in an
 * earlier (more specific) bucket never also receives a later one.
 */
async function fanOut(
  prisma: PrismaClient,
  ctx: EntryContext,
  actorId: string,
  buckets: Array<{
    typeKey: string;
    userIds: string[];
    title: string;
    body: string;
    data?: Record<string, unknown>;
  }>,
): Promise<void> {
  const alreadyNotified = new Set<string>([actorId]);
  const accessCache = new Map<string, boolean>();

  for (const bucket of buckets) {
    for (const userId of bucket.userIds) {
      if (!userId || alreadyNotified.has(userId)) continue;
      alreadyNotified.add(userId);

      let canSee = accessCache.get(userId);
      if (canSee === undefined) {
        canSee = await checkSpaceAccess(prisma, ctx.spaceId, userId, "viewer");
        accessCache.set(userId, canSee);
      }
      if (!canSee) continue;

      try {
        await dispatchNotification(prisma, {
          typeKey: bucket.typeKey,
          userId,
          workspaceId: ctx.workspaceId,
          about: null,
          title: bucket.title,
          body: bucket.body,
          data: {
            spaceId: ctx.spaceId,
            spaceName: ctx.spaceName,
            entryId: ctx.entryId,
            entryTitle: ctx.title,
            url: ctx.url,
            ...(bucket.data ?? {}),
          },
        });
      } catch (err) {
        // One bad recipient must never fail the request that triggered it.
        console.error(
          `[space-notify] ${bucket.typeKey} failed for user=${userId} entry=${ctx.entryId}:`,
          err instanceof Error ? err.message : err,
        );
      }
    }
  }
}

/** A new post was created — tell whoever it was assigned to. */
export async function notifyEntryCreated(
  prisma: PrismaClient,
  input: { spaceId: string; entryId: string; actorId: string },
): Promise<void> {
  const ctx = await loadEntryContext(prisma, input.spaceId, input.entryId);
  if (!ctx) return;
  const assignees = assigneeIdsFrom(ctx.fields, ctx.values);
  if (assignees.length === 0) return;

  const who = await actorName(prisma, input.actorId);
  await fanOut(prisma, ctx, input.actorId, [
    {
      typeKey: "space_entry_assigned",
      userIds: assignees,
      title: `${who} assigned you to "${ctx.title}"`,
      body: `New post in ${ctx.spaceName}.`,
      data: { event: "created" },
    },
  ]);
}

/**
 * A post changed. Users assigned by this very edit get the "assigned"
 * notification; everyone else already involved gets "updated".
 */
export async function notifyEntryUpdated(
  prisma: PrismaClient,
  input: {
    spaceId: string;
    entryId: string;
    actorId: string;
    previousValues: Record<string, FieldValue> | null;
    changedFieldIds: string[];
  },
): Promise<void> {
  const ctx = await loadEntryContext(prisma, input.spaceId, input.entryId);
  if (!ctx) return;

  const before = new Set(assigneeIdsFrom(ctx.fields, input.previousValues));
  const after = assigneeIdsFrom(ctx.fields, ctx.values);
  const newlyAssigned = after.filter((id) => !before.has(id));

  const changedNames = ctx.fields
    .filter((f) => input.changedFieldIds.includes(f.id))
    .map((f) => f.name);
  const changeSummary =
    changedNames.length > 0 ? `Changed: ${changedNames.join(", ")}.` : "The post was updated.";

  const who = await actorName(prisma, input.actorId);
  const [followers, alreadyTold] = await Promise.all([
    followerIds(prisma, ctx.entryId),
    recentlyToldAboutUpdate(prisma, ctx.entryId),
  ]);
  // A fresh assignment always goes out; only the quieter "updated" ping is
  // suppressed for someone who just heard about this post.
  const watchers = [...after, ctx.createdById, ...followers].filter(
    (id) => !alreadyTold.has(id),
  );

  await fanOut(prisma, ctx, input.actorId, [
    {
      typeKey: "space_entry_assigned",
      userIds: newlyAssigned,
      title: `${who} assigned you to "${ctx.title}"`,
      body: `In ${ctx.spaceName}.`,
      data: { event: "assigned" },
    },
    {
      typeKey: "space_entry_updated",
      userIds: watchers,
      title: `${who} updated "${ctx.title}"`,
      body: changeSummary,
      data: { event: "updated", changedFieldIds: input.changedFieldIds },
    },
  ]);
}

/**
 * Someone commented. Mentioned users get the mention notification; everyone
 * else involved gets the comment one.
 */
export async function notifyCommentAdded(
  prisma: PrismaClient,
  input: {
    spaceId: string;
    entryId: string;
    actorId: string;
    commentId: string;
    text: string;
    mentionedUserIds: string[];
  },
): Promise<void> {
  const ctx = await loadEntryContext(prisma, input.spaceId, input.entryId);
  if (!ctx) return;

  const excerpt = input.text.length > 200 ? `${input.text.slice(0, 200)}…` : input.text;
  const who = await actorName(prisma, input.actorId);

  const assignees = assigneeIdsFrom(ctx.fields, ctx.values);
  const involved = [ctx.createdById, ...assignees, ...(await followerIds(prisma, ctx.entryId))];

  await fanOut(prisma, ctx, input.actorId, [
    {
      typeKey: "space_mention",
      userIds: input.mentionedUserIds,
      title: `${who} mentioned you on "${ctx.title}"`,
      body: excerpt || "You were mentioned in a comment.",
      data: { event: "mention", commentId: input.commentId },
    },
    {
      typeKey: "space_comment_added",
      userIds: involved,
      title: `${who} commented on "${ctx.title}"`,
      body: excerpt || "New comment.",
      data: { event: "comment", commentId: input.commentId },
    },
  ]);
}

import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { Redis } from "ioredis";
import { reportError } from "../../lib/instrument.js";
import { publishWorkflowEvents } from "./events.js";

// `page.updated` (spec 080, T116; contracts/catalogue.md): a page write, and the spec 079 projection of a
// live document, publish at most once per 5 minutes per page. The window is one Redis key per page, taken
// with `SET NX EX`: the first write in a window takes it and publishes, the writes after it find it taken
// and publish nothing. The trade-off: a change made late in a window is not published on its own.

/** The debounce window, in seconds. */
export const PAGE_UPDATED_WINDOW_SECONDS = 300;

/** The Redis key that holds a page's current window. */
export function pageUpdatedKey(pageId: string): string {
  return `workflow:page-updated:${pageId}`;
}

/**
 * Publishes `page.updated` for a page write unless the page already published one in the window. Call it
 * after the write has committed. Without a Redis handle nothing is published: the window cannot be kept,
 * and an event the window does not cover would break the contract. Never throws; a Redis failure is
 * reported and the write goes on without an event.
 */
export async function publishPageUpdated(
  prisma: PrismaClient,
  redis: Redis | undefined,
  page: { pageId: string; workspaceId: string },
  actorId: string | null,
): Promise<void> {
  if (!redis) return;

  let claimed: string | null;
  try {
    claimed = await redis.set(pageUpdatedKey(page.pageId), "1", "EX", PAGE_UPDATED_WINDOW_SECONDS, "NX");
  } catch (err) {
    reportError(err, {
      tags: { area: "workflow-publish", reason: "page-updated-debounce" },
      extra: { pageId: page.pageId, workspaceId: page.workspaceId },
    });
    return;
  }
  if (claimed !== "OK") return;

  await publishWorkflowEvents(prisma, [{
    eventId: randomUUID(),
    type: "page.updated",
    workspaceId: page.workspaceId,
    actorId,
    item: { kind: "page", id: page.pageId },
    data: {},
  }]);
}

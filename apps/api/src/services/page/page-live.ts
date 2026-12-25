import type { PrismaClient } from "@prisma/client";
import { getRealtimeSocketService } from "../../lib/realtime-slot.js";
import { reportError } from "../../lib/instrument.js";
import type { SocketService } from "../../lib/socket-service.js";

/** Who hears about a page: the people who can open its project, or everybody in the workspace. */
export type PageRoom = { workspaceId: string; projectId: string | null };

/** Asked before a move, for `emitPageLeft`. */
export function pageRoom(prisma: PrismaClient, pageId: string): Promise<PageRoom | null> {
  return prisma.page.findUnique({ where: { id: pageId }, select: { workspaceId: true, projectId: true } });
}

type PageEvent = `page:${string}` | `snapshot:${string}`;

function send(socket: SocketService, { workspaceId, projectId }: PageRoom, event: PageEvent, payload: Record<string, unknown>, senderSocketId?: string): void {
  if (projectId === null) socket.emitToWorkspace(workspaceId, event, payload, senderSocketId);
  else socket.emitToProject(workspaceId, { projectId }, event, payload, senderSocketId);
}

/** `page:left` to those who heard about the page before it went to another project; they may not hear `page:moved`. */
export async function emitPageLeft(prisma: PrismaClient, pageId: string, before: PageRoom | null): Promise<void> {
  const socket = getRealtimeSocketService();
  if (!socket || !before) return;
  try {
    const now = await pageRoom(prisma, pageId);
    if (now?.projectId !== before.projectId) send(socket, before, "page:left", { pageId });
  } catch (err) {
    reportError(err, { tags: { area: "page-live", event: "page:left", pageId } });
  }
}

/**
 * A live event about a page (spec 086, contracts/realtime.md). It carries ids only, never a title or content, because a
 * page can be shared with a few people. About a page of a project only the people hear who can open the project. Never
 * fails the write it follows.
 */
export async function emitAboutPage(
  prisma: PrismaClient,
  pageId: string,
  event: PageEvent,
  extra: Record<string, unknown> = {},
  options: { senderSocketId?: string | undefined; socket?: SocketService | undefined } = {},
): Promise<void> {
  const socket = options.socket ?? getRealtimeSocketService();
  if (!socket) return;
  try {
    const room = await pageRoom(prisma, pageId);
    if (room) send(socket, room, event, { pageId, ...extra }, options.senderSocketId);
  } catch (err) {
    reportError(err, { tags: { area: "page-live", event, pageId } });
  }
}

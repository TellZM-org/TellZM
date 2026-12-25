import type { PrismaClient } from "@prisma/client";
import { getRealtimeSocketService } from "../../lib/realtime-slot.js";
import { reportError } from "../../lib/instrument.js";
import type { SocketService } from "../../lib/socket-service.js";

/**
 * A live event about a page (spec 086, contracts/realtime.md). It carries ids only, never a title or content, because a
 * page can be shared with a few people. About a page of a project only the people hear who can open the project. Never
 * fails the write it follows.
 */
export async function emitAboutPage(
  prisma: PrismaClient,
  pageId: string,
  event: `page:${string}` | `snapshot:${string}`,
  extra: Record<string, unknown> = {},
  options: { senderSocketId?: string | undefined; socket?: SocketService | undefined } = {},
): Promise<void> {
  const socket = options.socket ?? getRealtimeSocketService();
  if (!socket) return;
  try {
    const page = await prisma.page.findUnique({ where: { id: pageId }, select: { workspaceId: true, projectId: true } });
    if (!page) return;
    const payload = { pageId, ...extra };
    const { projectId, workspaceId } = page;
    if (projectId === null) socket.emitToWorkspace(workspaceId, event, payload, options.senderSocketId);
    else socket.emitToProject(workspaceId, { projectId }, event, payload, options.senderSocketId);
  } catch (err) {
    reportError(err, { tags: { area: "page-live", event, pageId } });
  }
}

import type { PrismaClient } from "@prisma/client";
import { reportError } from "../../lib/instrument.js";
import type { SocketService } from "../../lib/socket-service.js";

// Live events about a board (spec 086, contracts/realtime.md). They carry ids only. About a board on a page of a project
// only the people hear who can open the project, as with `emitAboutPage`.

type Socket = SocketService | null | undefined;
export type BoardPlace = { workspaceId: string; projectId: string | null };

/** Where a board is now; without a project in the library. Null when nobody listens or it cannot be told. */
export async function placeOfBoard(prisma: PrismaClient, socket: Socket, whiteboardId: string): Promise<BoardPlace | null> {
  if (!socket) return null;
  try {
    const board = await prisma.whiteboard.findUnique({
      where: { id: whiteboardId },
      select: { workspaceId: true, homePage: { select: { projectId: true } } },
    });
    return board && { workspaceId: board.workspaceId, projectId: board.homePage?.projectId ?? null };
  } catch (err) {
    reportError(err, { tags: { area: "diagrams-live", whiteboardId } });
    return null;
  }
}

export function emitAboutBoard(
  socket: Socket,
  event: `whiteboard:${string}` | `snapshot:${string}`,
  place: BoardPlace | null,
  payload: Record<string, unknown>,
): void {
  if (!socket || !place) return;
  const { workspaceId, projectId } = place;
  if (projectId === null) socket.emitToWorkspace(workspaceId, event, payload);
  else socket.emitToProject(workspaceId, { projectId }, event, payload);
}

import type { Server } from "socket.io";
import { allProjectsRoom, projectRoom, taskRoom } from "../services/project-access/rooms.js";

/**
 * What may be told to a whole workspace. Tasks, sections, projects and notifications are not in the list: their events
 * go through `emitToProject`, `emitToUser` or the helpers on top of them (spec 086). An event about something that can
 * lie in a project, such as a page, goes to the whole workspace only when it lies in none (`emitAboutPage`).
 */
export type WorkspaceEvent = `${
  | "app" | "app_component" | "app_instance" | "app_wire" | "base" | "billing" | "calendar" | "calendar_event" | "formula"
  | "item" | "page" | "portal" | "report" | "snapshot" | "space" | "subcalendar" | "whiteboard" | "wiki" | "workflow"}:${string}`;

type Logger = { info: (obj: unknown, msg?: string) => void } | null;

export class SocketService {
  private io: Server;
  private userSockets = new Map<string, Set<string>>();
  private log: Logger = null;

  constructor(io: Server, log: Logger = null) {
    this.io = io;
    this.log = log;
  }

  setLogger(log: Logger) {
    this.log = log;
  }

  registerSocket(userId: string, socketId: string) {
    const sockets = this.userSockets.get(userId) ?? new Set();
    sockets.add(socketId);
    this.userSockets.set(userId, sockets);
  }

  unregisterSocket(userId: string, socketId: string) {
    const sockets = this.userSockets.get(userId);
    if (sockets) {
      sockets.delete(socketId);
      if (sockets.size === 0) this.userSockets.delete(userId);
    }
  }

  emitToWorkspace(workspaceId: string, event: WorkspaceEvent, payload: unknown, excludeSocketId?: string) {
    const room = `workspace:${workspaceId}`;
    if (excludeSocketId) {
      this.io.to(room).except(excludeSocketId).emit(event, payload);
    } else {
      this.io.to(room).emit(event, payload);
    }
  }

  /**
   * An event with something of a project in it: reaches only people who can open the project, and people one of the
   * tasks is assigned to. For an event about a task, name the task and all tasks above it. Somebody in several of the
   * rooms gets it once.
   */
  emitToProject(
    workspaceId: string,
    about: { projectId: string; taskIds?: readonly string[] },
    event: string,
    payload: unknown,
    excludeSocketId?: string,
  ) {
    const rooms = [allProjectsRoom(workspaceId), projectRoom(about.projectId), ...(about.taskIds ?? []).map(taskRoom)];
    const people = this.io.to(rooms);
    (excludeSocketId ? people.except(excludeSocketId) : people).emit(event, payload);
  }

  emitToUser(userId: string, event: string, payload: unknown) {
    const sockets = this.userSockets.get(userId);
    if (sockets) {
      for (const socketId of sockets) {
        this.io.to(socketId).emit(event, payload);
      }
    }
  }

  /**
   * Feature 053 — broadcast to a draft co-edit room. Sockets join the
   * `draft:{draftId}` room via the `draft:join` socket event handled in
   * socket.plugin.ts. The server pre-validates that the joining socket is
   * already in the parent `workspace:{workspaceId}` room.
   */
  emitToDraft(draftId: string, event: string, payload: unknown, excludeSocketId?: string) {
    const room = `draft:${draftId}`;
    if (excludeSocketId) {
      this.io.to(room).except(excludeSocketId).emit(event, payload);
    } else {
      this.io.to(room).emit(event, payload);
    }
    // Structured-log so SC-002a / SC-008 latency budgets are measurable.
    if (this.log) {
      const sockets = this.io.sockets.adapter.rooms.get(room);
      const listenerCount = sockets ? sockets.size - (excludeSocketId ? 1 : 0) : 0;
      const payloadSize = (() => {
        try { return JSON.stringify(payload ?? {}).length; } catch { return -1; }
      })();
      this.log.info(
        { draftId, event, payloadSize, listenerCount },
        "[draft-emit]",
      );
    }
  }

  /**
   * Feature 066 — broadcast to a per-board room. Sockets join `whiteboard:{id}`
   * via the `whiteboard:join` event (socket.plugin.ts), which admits a socket
   * only to a board in its own workspace that the user may view
   * (lib/whiteboard-room-access.ts), and drops it when that access is lost.
   */
  emitToWhiteboard(whiteboardId: string, event: string, payload: unknown, excludeSocketId?: string) {
    const room = `whiteboard:${whiteboardId}`;
    if (excludeSocketId) {
      this.io.to(room).except(excludeSocketId).emit(event, payload);
    } else {
      this.io.to(room).emit(event, payload);
    }
  }

  /**
   * Spec 079 — broadcast to a page's live-document room. Sockets join
   * `page:{pageId}` through `page:join` (plugins/socket-page-room.ts), which
   * admits only a socket whose user may view the page.
   */
  emitToPage(pageId: string, event: string, payload: unknown, excludeSocketId?: string) {
    const room = `page:${pageId}`;
    if (excludeSocketId) {
      this.io.to(room).except(excludeSocketId).emit(event, payload);
    } else {
      this.io.to(room).emit(event, payload);
    }
  }
}

import type { FastifyInstance } from "fastify";
import type { Server, Socket } from "socket.io";
import { hasCapability } from "../services/permission-resolver.service.js";
import { notifyUserAccessChanged } from "../services/page/live/access-notify.js";
import { isProjectAccessListener, setProjectAccessListener } from "../services/project-access/changes.js";
import { isProjectRoom, projectRoomsOf } from "../services/project-access/rooms.js";

/**
 * Keeps every connection in the rooms of the projects its person sees (spec 086, contracts/realtime.md): at the
 * connection, after each change of access, and once a minute for a change nobody reported. At the same moments it takes
 * people out of the rooms of drafts who may not start processes any more (spec 088).
 */
const SWEEP_MS = 60_000;

export type ProjectRooms = {
  /** Before the connection exists: reads the rooms, so that no event is missed between connecting and joining. */
  prepare(socket: Socket): Promise<void>;
  /** The connection exists: joins them. */
  join(socket: Socket): void;
  stop(): void;
};

export function startProjectRooms(fastify: FastifyInstance, io: Server, sweepMs = SWEEP_MS): ProjectRooms {
  /** Changes so far in each workspace: one that arrives while a connection is being made is applied again. */
  const changes = new Map<string, number>();
  /** One calculation at a time in each workspace, so that an older answer never overwrites a newer one. */
  const queue = new Map<string, Promise<void>>();

  function connections(workspaceId: string): Socket[] {
    const ids = io.sockets.adapter.rooms.get(`workspace:${workspaceId}`) ?? [];
    return [...ids].flatMap((id) => io.sockets.sockets.get(id) ?? []);
  }

  /** The right counts for all drafts of the workspace, so one question answers for every draft the person has open. */
  async function leaveDrafts(workspaceId: string, userId: string, sockets: readonly Socket[]): Promise<void> {
    const open = sockets.flatMap((socket) => [...socket.rooms].filter((room) => room.startsWith("draft:")).map((room) => ({ socket, room })));
    if (open.length === 0 || (await hasCapability(fastify.prisma, userId, workspaceId, "trigger_processes"))) return;
    await Promise.all(open.map(({ socket, room }) => socket.leave(room)));
  }

  async function apply(workspaceId: string, userIds?: readonly string[], rights = false): Promise<void> {
    const byPerson = new Map<string, Socket[]>();
    for (const socket of connections(workspaceId)) {
      const userId = String(socket.data["userId"]);
      if (userIds === undefined || userIds.includes(userId)) byPerson.set(userId, [...(byPerson.get(userId) ?? []), socket]);
    }
    if (byPerson.size === 0) return;
    for (const [userId, sockets] of byPerson) await leaveDrafts(workspaceId, userId, sockets);
    const rooms = await projectRoomsOf(fastify.prisma, workspaceId, [...byPerson.keys()]);
    for (const [userId, sockets] of byPerson) {
      const wanted = rooms.get(userId) ?? new Set<string>();
      let changed = false;
      for (const socket of sockets) {
        const closed = [...socket.rooms].filter((room) => isProjectRoom(room) && !wanted.has(room));
        const opened = [...wanted].filter((room) => !socket.rooms.has(room));
        if (closed.length === 0 && opened.length === 0) {
          if (rights) socket.emit("access:changed", { workspaceId, only: "rights" });
          continue;
        }
        changed = true;
        await Promise.all(closed.map((room) => socket.leave(room)));
        await socket.join(opened);
        socket.emit("access:changed", { workspaceId });
      }
      // Pages of a project follow it: their live rooms ask again.
      if (changed) notifyUserAccessChanged(userId);
    }
  }

  function enqueue(workspaceId: string, userIds?: readonly string[], rights?: true): Promise<void> {
    const run = (queue.get(workspaceId) ?? Promise.resolve())
      .then(() => apply(workspaceId, userIds, rights))
      .catch((err: unknown) => fastify.log.warn({ err, workspaceId }, "project rooms could not be updated"));
    queue.set(workspaceId, run);
    void run.then(() => {
      if (queue.get(workspaceId) === run) queue.delete(workspaceId);
    });
    return run;
  }

  const listener = (change: { workspaceId: string; userIds?: string[]; rights?: true }): Promise<void> => {
    changes.set(change.workspaceId, (changes.get(change.workspaceId) ?? 0) + 1);
    return enqueue(change.workspaceId, change.userIds, change.rights);
  };
  setProjectAccessListener(listener);

  let sweeping = false;
  const sweeper = setInterval(() => {
    if (sweeping) return;
    sweeping = true;
    void (async () => {
      const workspaceIds = new Set([...io.sockets.sockets.values()].map((socket) => String(socket.data["workspaceId"])));
      for (const workspaceId of workspaceIds) await enqueue(workspaceId);
    })().finally(() => {
      sweeping = false;
    });
  }, sweepMs);
  sweeper.unref?.();

  return {
    async prepare(socket) {
      const userId = String(socket.data["userId"]);
      const workspaceId = String(socket.data["workspaceId"]);
      socket.data["changesSeen"] = changes.get(workspaceId) ?? 0;
      socket.data["projectRooms"] = [...((await projectRoomsOf(fastify.prisma, workspaceId, [userId])).get(userId) ?? [])];
    },
    join(socket) {
      const workspaceId = String(socket.data["workspaceId"]);
      const rooms: unknown = socket.data["projectRooms"];
      if (Array.isArray(rooms)) void Promise.resolve(socket.join(rooms.map(String)));
      delete socket.data["projectRooms"];
      if ((changes.get(workspaceId) ?? 0) !== socket.data["changesSeen"]) {
        void enqueue(workspaceId, [String(socket.data["userId"])]);
      }
    },
    stop() {
      clearInterval(sweeper);
      if (isProjectAccessListener(listener)) setProjectAccessListener(null);
    },
  };
}

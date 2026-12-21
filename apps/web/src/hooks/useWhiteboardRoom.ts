"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useUser } from "@edition/auth";
import { getSocket } from "../lib/socket";
import { useSocketReady } from "../lib/socket-store";
import { colorForUser, type PresenceUser } from "../lib/whiteboard-presence";

const PRESENCE_TTL_MS = 60_000;
const SWEEP_INTERVAL_MS = 15_000;
const THROTTLE_MS = 50; // ~20 Hz

type PresencePayload = {
  whiteboardId: string;
  x: number;
  y: number;
  selectedIds: string[];
  name: string | null;
  color: string;
};

export function useWhiteboardRoom(whiteboardId: string | null) {
  const { user } = useUser();
  const [others, setOthers] = useState<Record<string, PresenceUser>>({});
  const lastSentRef = useRef(0);
  // Caches the last payload this socket actually sent, so a
  // whiteboard:presence_request (fired at a later joiner) can be answered
  // immediately without waiting for the next throttled tick — and so an
  // editor that never calls sendPresence again (drawio, an idle Excalidraw
  // user) still has something to reply with.
  const lastPresenceRef = useRef<PresencePayload | null>(null);
  // Keep the latest user identity available to the join effect without
  // making the effect depend on `user` (which would re-join the room every
  // time Clerk's user object changes identity).
  const userRef = useRef(user);
  userRef.current = user;

  // Re-run the join/presence effect when the socket connects after mount
  // (hard refresh / deep-link into a diagram). getSocket() is still the gate;
  // `ready` is only the re-run trigger.
  const ready = useSocketReady();

  useEffect(() => {
    const socket = getSocket();
    if (!socket || !whiteboardId) return;
    // Initial presence: makes a joiner immediately visible to existing
    // members even before moving a cursor. This is what makes drawio
    // presence work at all (it never reports pointer coordinates — see
    // DrawioEditor) and covers an idle Excalidraw user too. Sent directly
    // (not via sendPresence) so it bypasses the throttle and doesn't
    // perturb lastSentRef for the caller's own subsequent sendPresence calls.
    const u = userRef.current;
    const initialPresence: PresencePayload = {
      whiteboardId,
      x: 0,
      y: 0,
      selectedIds: [],
      name: u?.firstName ?? u?.fullName ?? null,
      color: colorForUser(u?.id ?? "anon"),
    };
    lastPresenceRef.current = initialPresence;
    const join = () => {
      socket.emit("whiteboard:join", { whiteboardId });
      socket.emit("whiteboard:presence", lastPresenceRef.current);
    };
    // The server forgets the room with the connection: without joining again, a
    // board that was open during a short cut would never get a change any more.
    // Not connected yet: `connect` is still to come.
    if (socket.connected) join();
    socket.on("connect", join);

    const onPresence = (p: PresenceUser & { whiteboardId: string }) => {
      if (p.whiteboardId !== whiteboardId) return;
      // PresenceUser.color is required; default a missing/empty inbound
      // color rather than let `undefined` leak into rendered avatars.
      const color = p.color && p.color.length > 0 ? p.color : colorForUser(p.userId);
      setOthers((prev) => ({ ...prev, [p.userId]: { ...p, color, lastSeen: Date.now() } }));
    };
    const onLeft = (p: { whiteboardId: string; userId: string }) => {
      if (p.whiteboardId !== whiteboardId) return;
      setOthers((prev) => {
        const n = { ...prev };
        delete n[p.userId];
        return n;
      });
    };
    // A new member just joined and the server is asking existing members to
    // re-announce themselves so the newcomer sees who's already here.
    const onPresenceRequest = (p: { whiteboardId: string }) => {
      if (p.whiteboardId !== whiteboardId) return;
      if (!lastPresenceRef.current) return;
      socket.emit("whiteboard:presence", lastPresenceRef.current);
    };
    socket.on("whiteboard:presence", onPresence);
    socket.on("whiteboard:presence_left", onLeft);
    socket.on("whiteboard:presence_request", onPresenceRequest);

    const sweep = setInterval(() => {
      const cutoff = Date.now() - PRESENCE_TTL_MS;
      setOthers((prev) => {
        let changed = false;
        const n: Record<string, PresenceUser> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (v.lastSeen >= cutoff) n[k] = v;
          else changed = true;
        }
        return changed ? n : prev;
      });
    }, SWEEP_INTERVAL_MS);

    return () => {
      socket.emit("whiteboard:leave", { whiteboardId });
      socket.off("connect", join);
      socket.off("whiteboard:presence", onPresence);
      socket.off("whiteboard:presence_left", onLeft);
      socket.off("whiteboard:presence_request", onPresenceRequest);
      clearInterval(sweep);
      setOthers({});
    };
  }, [whiteboardId, ready]);

  const sendPresence = useCallback(
    (p: { x: number; y: number; selectedIds?: string[] }) => {
      const socket = getSocket();
      if (!socket || !whiteboardId) return;
      const now = Date.now();
      if (now - lastSentRef.current < THROTTLE_MS) return;
      lastSentRef.current = now;
      const payload: PresencePayload = {
        whiteboardId,
        x: p.x,
        y: p.y,
        selectedIds: p.selectedIds ?? [],
        name: user?.firstName ?? user?.fullName ?? null,
        color: colorForUser(user?.id ?? "anon"),
      };
      lastPresenceRef.current = payload;
      socket.emit("whiteboard:presence", payload);
    },
    [whiteboardId, user],
  );

  return { others, sendPresence };
}

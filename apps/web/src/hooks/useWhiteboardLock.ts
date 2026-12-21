"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getSocket } from "../lib/socket";
import { useSocketReady } from "../lib/socket-store";

const LOCK_HEARTBEAT_MS = 10_000;

export type LockState = {
  whiteboardId: string;
  holderUserId: string | null;
  holderName?: string | null;
  expiresAt?: number;
};

type LockAck = { granted: boolean; state: LockState };

type UseWhiteboardLockOpts = {
  enabled: boolean;
  name: string | null;
};

export function useWhiteboardLock(whiteboardId: string | null, opts: UseWhiteboardLockOpts) {
  const { enabled, name } = opts;
  const [holderUserId, setHolderUserId] = useState<string | null>(null);
  const [holderName, setHolderName] = useState<string | null>(null);
  const [isHolder, setIsHolder] = useState(false);

  // Re-run the lock_state subscription effect when the socket connects after
  // mount (hard refresh / deep-link). getSocket() stays the gate; `ready` is
  // only the re-run trigger.
  const ready = useSocketReady();

  // The userId the server granted THIS socket in its last successful
  // acquire/takeover ack. Displacement is judged against this, not against
  // `holderUserId` in local state, per the brief: the client can't map its
  // own identity onto an inbound broadcast, so it remembers what the server
  // told it directly.
  const grantedHolderUserIdRef = useRef<string | null>(null);
  const heartbeatRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const nameRef = useRef(name);
  nameRef.current = name;

  // True while an acquire()/takeover() request is awaiting its ack. The
  // server broadcasts `whiteboard:lock_state` to the whole room — including
  // the requesting socket itself, since io.to() includes room members that
  // sent the triggering event — BEFORE it invokes the ack callback. On an
  // uncontested acquire that means this client can receive a `lock_state`
  // naming itself as the new holder before `grantedHolderUserIdRef` has been
  // set (it's only set inside the ack), which would otherwise look like a
  // displacement and cause a spurious clearHolding() → isHolder flickers
  // false then immediately true when the ack lands. The ack is authoritative
  // for our own request, so inbound broadcasts are ignored while one is
  // in-flight; a genuine later displacement still arrives (and is honored)
  // after the ack clears this flag.
  const pendingRef = useRef(false);

  const stopHeartbeat = useCallback(() => {
    if (heartbeatRef.current !== null) {
      clearInterval(heartbeatRef.current);
      heartbeatRef.current = null;
    }
  }, []);

  const startHeartbeat = useCallback(
    (id: string) => {
      stopHeartbeat();
      heartbeatRef.current = setInterval(() => {
        const socket = getSocket();
        if (!socket) return;
        socket.emit("whiteboard:lock_heartbeat", { whiteboardId: id });
      }, LOCK_HEARTBEAT_MS);
    },
    [stopHeartbeat],
  );

  const clearHolding = useCallback(() => {
    grantedHolderUserIdRef.current = null;
    setIsHolder(false);
    stopHeartbeat();
  }, [stopHeartbeat]);

  const requestLock = useCallback(
    (event: "whiteboard:lock_request" | "whiteboard:lock_takeover") => {
      const socket = getSocket();
      if (!socket || !enabled || !whiteboardId) return;
      const id = whiteboardId;
      pendingRef.current = true;
      socket.emit(
        event,
        { whiteboardId: id, name: nameRef.current },
        (ack: LockAck) => {
          pendingRef.current = false;
          if (ack.granted) {
            grantedHolderUserIdRef.current = ack.state.holderUserId;
            setIsHolder(true);
            startHeartbeat(id);
          } else {
            clearHolding();
          }
          // Adopt the ack's authoritative state for the DISPLAY fields on
          // both branches. On grant this just reconfirms our own identity
          // (harmless — the UI gates on `isHolder`, not on holderUserId,
          // for "am I editing"). On denial it's the fix: the server's
          // `lock_state` broadcast that named the real holder may have
          // arrived while `pendingRef` was still true and been suppressed
          // by `onLockState` below, so without this the denied ack would
          // otherwise leave `holderUserId` stuck at null — hiding the
          // "<holder> is editing / Take over" banner entirely and showing
          // the dead "Start editing" affordance instead.
          setHolderUserId(ack.state.holderUserId);
          setHolderName(ack.state.holderName ?? null);
        },
      );
    },
    [enabled, whiteboardId, startHeartbeat, clearHolding],
  );

  const acquire = useCallback(() => {
    requestLock("whiteboard:lock_request");
  }, [requestLock]);

  const takeover = useCallback(() => {
    requestLock("whiteboard:lock_takeover");
  }, [requestLock]);

  const release = useCallback(() => {
    const socket = getSocket();
    clearHolding();
    if (!socket || !enabled || !whiteboardId) return;
    socket.emit("whiteboard:lock_release", { whiteboardId });
  }, [enabled, whiteboardId, clearHolding]);

  useEffect(() => {
    const socket = getSocket();
    setHolderUserId(null);
    setHolderName(null);
    clearHolding();

    if (!socket || !enabled || !whiteboardId) {
      return;
    }

    const id = whiteboardId;

    const onLockState = (state: LockState) => {
      // Ignore inbound broadcasts while our own acquire()/takeover() request
      // is awaiting its ack — the server emits `lock_state` to the whole
      // room (including us) before invoking the ack, so on an uncontested
      // grant this listener would otherwise fire first, naming us as
      // holder while `grantedHolderUserIdRef` is still unset, and
      // spuriously clear our holding a moment before the ack sets it. The
      // ack is authoritative for our own request.
      if (pendingRef.current) return;
      if (state.whiteboardId !== id) return;
      setHolderUserId(state.holderUserId);
      setHolderName(state.holderName ?? null);
      // Displacement rule: a broadcast that isn't naming the socket we were
      // granted (freed, or someone else) means we no longer hold the lock.
      // A broadcast that reconfirms our own granted holder leaves isHolder
      // unchanged (it's already true).
      if (state.holderUserId === null || state.holderUserId !== grantedHolderUserIdRef.current) {
        clearHolding();
      }
    };
    socket.on("whiteboard:lock_state", onLockState);

    return () => {
      socket.off("whiteboard:lock_state", onLockState);
      const socketNow = getSocket();
      if (socketNow && grantedHolderUserIdRef.current !== null) {
        socketNow.emit("whiteboard:lock_release", { whiteboardId: id });
      }
      clearHolding();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [whiteboardId, enabled, ready]);

  return { holderUserId, holderName, isHolder, acquire, release, takeover };
}

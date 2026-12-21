"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getSocket } from "../lib/socket";
import { useSocketReady } from "../lib/socket-store";
import { ArrivedPatches, type DrawioEditor, type DrawioPatchMessage, type DrawioPatchOutbound } from "../lib/drawio-patch";

/** Patches in a row that draw.io could not apply, before only one person may edit at a time. */
const MAX_FAILED_PATCHES = 3;

/**
 * Feature 068 — the live side of a draw.io diagram: sends this editor's patches
 * to the others in the `whiteboard:{id}` room and hands theirs on. What the
 * canvas does with them, and what is stored when, is `lib/drawio-sync`.
 */
export function useDrawioCoedit(whiteboardId: string | null) {
  const ready = useSocketReady();
  const [clientId] = useState(() => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
  const seqRef = useRef(0);
  const [arrived] = useState(() => new ArrivedPatches());
  const patchHandlerRef = useRef<((patch: unknown) => void) | null>(null);
  const replacedHandlerRef = useRef<(() => void) | null>(null);
  const failedRef = useRef(0);
  const [isDegraded, setDegraded] = useState(false);

  const sendPatch = useCallback(
    (p: { patch: unknown; checksum: string }) => {
      // Counted also without a connection: the others then see that one is missing.
      const seq = ++seqRef.current;
      if (!whiteboardId) return;
      const message: DrawioPatchOutbound = { whiteboardId, ...p, clientId, seq };
      getSocket()?.emit("whiteboard:drawio_patch", message);
    },
    [clientId, whiteboardId],
  );

  /** Goes with a save: it contains every change made here so far. */
  const sentMark = useCallback((): DrawioEditor => ({ id: clientId, seq: seqRef.current }), [clientId]);

  const haveAllOf = useCallback((editor: DrawioEditor | undefined) => arrived.haveAllOf(editor), [arrived]);

  const onRemotePatch = useCallback((handler: ((patch: unknown) => void) | null) => {
    patchHandlerRef.current = handler;
  }, []);

  /** The diagram was written as a whole by an assistant. */
  const onReplaced = useCallback((handler: (() => void) | null) => {
    replacedHandlerRef.current = handler;
  }, []);

  /** draw.io's answer to a patch. Returns whether the canvas now lacks it. */
  const patchAnswered = useCallback((ok: boolean): boolean => {
    failedRef.current = ok ? 0 : failedRef.current + 1;
    if (failedRef.current >= MAX_FAILED_PATCHES) setDegraded(true);
    return !ok;
  }, []);

  const markResynced = useCallback(() => {
    failedRef.current = 0;
    setDegraded(false);
  }, []);

  useEffect(() => {
    const socket = getSocket();
    if (!socket || !whiteboardId) return;
    const onPatch = (message: DrawioPatchMessage) => {
      if (message?.whiteboardId !== whiteboardId || !arrived.accept(message)) return;
      patchHandlerRef.current?.(message.patch);
    };
    const onResync = (message: { whiteboardId: string; reason: string }) => {
      // Other reasons come from tabs of an earlier version, and are about themselves.
      if (message?.whiteboardId === whiteboardId && message.reason === "mcp_edit") replacedHandlerRef.current?.();
    };
    socket.on("whiteboard:drawio_patch", onPatch);
    socket.on("whiteboard:drawio_resync", onResync);
    return () => {
      socket.off("whiteboard:drawio_patch", onPatch);
      socket.off("whiteboard:drawio_resync", onResync);
    };
  }, [arrived, whiteboardId, ready]);

  return { sendPatch, sentMark, onRemotePatch, onReplaced, haveAllOf, patchAnswered, markResynced, isDegraded };
}

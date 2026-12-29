"use client";

import { useEffect, useRef } from "react";
import { useSocketEvent, useSocketReconnect } from "./socket";
import { useSocketReady } from "./socket-store";

/**
 * Runs when what the person may see changed, or may have changed unnoticed (spec 086): the server says so with
 * `access:changed`, but only to an open connection and only for its workspace. So a connection that comes back, and the
 * new one after a switch to another workspace, count as a change too.
 */
export function useAccessMayHaveChanged(handler: () => void): void {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;
  // Only another right (spec 088): what the person sees is the same. The rights are loaded again by the socket bridge.
  useSocketEvent("access:changed", (change) => {
    if (change["only"] !== "rights") handler();
  });
  useSocketReconnect(handler);

  const ready = useSocketReady();
  const hadConnection = useRef(false);
  useEffect(() => {
    if (!ready) return;
    if (hadConnection.current) handlerRef.current();
    hadConnection.current = true;
  }, [ready]);
}

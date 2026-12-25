"use client";

import { io, type Socket } from "socket.io-client";
import { useEffect, useRef, useCallback } from "react";
import { setSocketAuthRefused, setSocketConnected, setSocketRefused, useSocketReady } from "./socket-store";
import { isDemoSocketToken } from "./socket-token";
import { socketUrl } from "./api-url";

let socketInstance: Socket | null = null;
let authRetry: ReturnType<typeof setTimeout> | null = null;
/** Connects a socket whose sign-in ended again when the tab gets the focus back (T101). */
let focusRetry: (() => void) | null = null;

/**
 * The waits before connecting again after the server refused the session
 * token (`UNAUTHORIZED`) or could not check the membership (`UNAVAILABLE`),
 * the last repeated (spec 079, Phase 7 fix round 2,
 * I-A). A session token lasts about a minute, so a reconnect later than that
 * carried an expired one; every attempt asks for a fresh token.
 */
export const SOCKET_AUTH_RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000] as const;

function clearAuthRetry(): void {
  if (authRetry !== null) clearTimeout(authRetry);
  authRetry = null;
}

function clearFocusRetry(): void {
  if (focusRetry !== null && typeof window !== "undefined") window.removeEventListener("focus", focusRetry);
  focusRetry = null;
}

/**
 * The one socket of the app (tasks, notifications, whiteboards, live pages).
 * `getToken` is asked on every connection attempt, the automatic reconnects
 * included. A refusal by the server is not retried by socket.io itself:
 * - `UNAUTHORIZED` (the token): the same socket connects again after
 *   `SOCKET_AUTH_RETRY_MS`, with a fresh token, so everything bound to it
 *   stays bound; not when there is no token (signed out).
 * - `UNAVAILABLE` (the server could not check the membership, fix round 3,
 *   N4): tried again the same way.
 * - `FORBIDDEN` (not a member of the workspace) is final: the socket is
 *   dropped, which every user of it sees as no socket (a live page hands its
 *   changes over to REST).
 * - `UNAUTHORIZED` for a demo session's token (`demo:…`, spec 079 T070) is
 *   final too: a demo token does not expire within minutes like a session
 *   token, and where the server does not accept demo sockets (production)
 *   retrying would only repeat the refusal.
 * - The sign-in ended (T101): `UNAUTHORIZED` with no token to send, or a second
 *   one in a row with a fresh token, sets `socketAuthRefused` until the socket
 *   connects again; a live page then says the session ended. A refusal with
 *   no token is not retried on a timer, but when the tab gets the focus back
 *   (the person may have signed in in another tab).
 */
export function createSocket(getToken: () => Promise<string | null>, workspaceId: string): Socket {
  if (socketInstance !== null) disconnectSocket();
  setSocketRefused(false);

  let tokenMissing = false;
  let demoToken = false;
  let refusals = 0;
  /** `UNAUTHORIZED` answers in a row with a token sent. */
  let unauthorized = 0;
  const socket = io(socketUrl(), {
    auth: (cb: (data: { token: string }) => void) => {
      getToken().then(
        (token) => {
          tokenMissing = token === null || token === "";
          demoToken = isDemoSocketToken(token);
          cb({ token: token ?? "" });
        },
        () => {
          tokenMissing = true;
          demoToken = false;
          cb({ token: "" });
        },
      );
    },
    query: { workspaceId },
    reconnection: true,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 10000,
  });
  socketInstance = socket;
  if (typeof window !== "undefined") {
    focusRetry = () => {
      if (socketInstance === socket && !socket.connected && tokenMissing) socket.connect();
    };
    window.addEventListener("focus", focusRetry);
  }

  socket.on("connect", () => {
    refusals = 0;
    unauthorized = 0;
    clearAuthRetry();
    setSocketAuthRefused(false);
  });
  socket.on("connect_error", (error: Error) => {
    if (socketInstance !== socket) return;
    if (error.message === "FORBIDDEN" || (error.message === "UNAUTHORIZED" && demoToken)) {
      // Final: no socket will come; a live page goes to ordinary saving at once (T076 M4).
      setSocketRefused(true);
      disconnectSocket();
      setSocketConnected(false);
      return;
    }
    if (error.message === "UNAUTHORIZED") {
      if (tokenMissing || unauthorized > 0) setSocketAuthRefused(true);
      if (!tokenMissing) unauthorized += 1;
    }
    const retried = error.message === "UNAUTHORIZED" ? !tokenMissing : error.message === "UNAVAILABLE";
    if (!retried) return;
    const wait = SOCKET_AUTH_RETRY_MS[Math.min(refusals, SOCKET_AUTH_RETRY_MS.length - 1)]!;
    refusals += 1;
    clearAuthRetry();
    authRetry = setTimeout(() => {
      authRetry = null;
      if (socketInstance === socket && !socket.connected) socket.connect();
    }, wait);
  });

  return socket;
}

export function getSocket(): Socket | null {
  return socketInstance;
}

export function disconnectSocket() {
  clearAuthRetry();
  clearFocusRetry();
  setSocketAuthRefused(false);
  if (socketInstance) {
    socketInstance.disconnect();
    socketInstance = null;
  }
}

export function useSocket(): Socket | null {
  return socketInstance;
}

export function useSocketEvent(
  event: string,
  handler: (data: Record<string, unknown>) => void,
) {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  // Depend on the global socket-ready signal so this effect re-runs and binds
  // when the async socket connects — not only at mount. Without this, a hook
  // that mounted before getSocket() was non-null (hard refresh / deep-link)
  // would bind nothing and never re-bind. getSocket() stays the actual gate;
  // `ready` is only the re-run trigger.
  const ready = useSocketReady();

  const stableHandler = useCallback((data: Record<string, unknown>) => {
    handlerRef.current(data);
  }, []);

  useEffect(() => {
    const socket = getSocket();
    if (!socket) return;

    socket.on(event, stableHandler);
    return () => {
      socket.off(event, stableHandler);
    };
  }, [event, stableHandler, ready]);
}

export function usePresencePing(view: string) {
  useEffect(() => {
    const socket = getSocket();
    if (!socket) return;

    const ping = () => {
      socket.emit("presence:ping", { view });
    };

    ping();
    const interval = setInterval(ping, 30000);

    return () => clearInterval(interval);
  }, [view]);
}

export function useSocketReconnect(onReconnect: () => void) {
  const handlerRef = useRef(onReconnect);
  handlerRef.current = onReconnect;
  // As in useSocketEvent: the socket may come after this hook, and a new one after a switch of workspaces.
  const ready = useSocketReady();

  useEffect(() => {
    const socket = getSocket();
    if (!socket) return;

    let wasDisconnected = false;

    const onDisconnect = () => {
      wasDisconnected = true;
    };

    const onConnect = () => {
      if (wasDisconnected) {
        handlerRef.current();
        wasDisconnected = false;
      }
    };

    socket.on("disconnect", onDisconnect);
    socket.on("connect", onConnect);

    return () => {
      socket.off("disconnect", onDisconnect);
      socket.off("connect", onConnect);
    };
  }, [ready]);
}

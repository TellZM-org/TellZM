"use client";

import { useEffect, useRef, useState } from "react";
import { useAuth } from "@edition/auth";
import { useParams } from "next/navigation";
import { createSocket, disconnectSocket } from "./socket";
import { socketAuthToken } from "./socket-token";
import { setSocketConnected } from "./socket-store";
import { useWorkspaceBySlug } from "../hooks/useWorkspace";

/**
 * Creates the singleton socket when the realtime flag is on, there is a token
 * (a Clerk session, or else a stored demo session token — spec 079 T070), and
 * a workspace is known. Returns `ready` — true once the socket instance
 * exists — so the bridge can defer mounting its event handlers until getSocket()
 * is non-null (otherwise the handler effects bind to null and never re-bind).
 * Flag off → always returns false and never calls createSocket.
 */
export function useSocketConnection(): boolean {
  const enabled = process.env["NEXT_PUBLIC_REALTIME_ENABLED"] === "true";
  const { getToken, isLoaded, isSignedIn, userId } = useAuth();
  const params = useParams<{ workspaceSlug?: string }>();
  const slug = params?.workspaceSlug;
  // useWorkspaceBySlug filters the already-fetched useWorkspaces() list
  // client-side — no extra request — so this is safe to call unconditionally.
  const { data: workspace } = useWorkspaceBySlug(slug);
  const workspaceId = workspace?.id;
  const [ready, setReady] = useState(false);

  // Capture getToken in a ref so the effect below doesn't depend on its
  // identity — if Clerk's useAuth().getToken were ever not referentially
  // stable across renders, depending on it directly would re-run the effect
  // every render, tearing down and recreating the socket in a loop.
  const getTokenRef = useRef(getToken);
  getTokenRef.current = getToken;
  const isSignedInRef = useRef(isSignedIn);
  isSignedInRef.current = isSignedIn;

  // `userId` is a dependency: another person signing in gets a socket of their own, never the earlier
  // person's (spec 079: a live page sends nothing of one person on another's socket).
  useEffect(() => {
    // Not before Clerk knows whether someone is signed in: until then a stored demo token could stand in for them.
    if (!enabled || !workspaceId || !isLoaded) return;
    let cancelled = false;
    // Clerk is asked only while someone is signed in; with nobody signed in, a stored demo token is used.
    // Only ever the token of the person this socket is made for (T101).
    const person = typeof userId === "string" ? userId : undefined;
    const tokenFor = () => socketAuthToken(isSignedInRef.current ? () => getTokenRef.current() : null, person);
    void (async () => {
      const token = await tokenFor();
      if (cancelled || !token) return;
      // Every connection attempt asks for a fresh token: a session token lasts about a minute (I-A).
      createSocket(tokenFor, workspaceId);
      // Flip the global readiness signal so editor hooks that mounted before
      // the socket existed (useSocketEvent / useWhiteboardRoom /
      // useWhiteboardLock) re-run their bind effects now that getSocket() is
      // non-null. `setReady` below is local to this component (it gates the
      // central SocketBridge); the global signal is what reaches those hooks.
      setSocketConnected(true);
      setReady(true);
    })();
    return () => {
      cancelled = true;
      setReady(false);
      setSocketConnected(false);
      disconnectSocket();
    };
  }, [enabled, isLoaded, isSignedIn, workspaceId, userId]);

  return ready;
}

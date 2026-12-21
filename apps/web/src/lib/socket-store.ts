"use client";

import { create } from "zustand";

/**
 * Global socket-readiness signal.
 *
 * The singleton socket is created asynchronously (see useSocketConnection)
 * after the user's Clerk token resolves — but editor hooks (useSocketEvent,
 * useWhiteboardRoom, useWhiteboardLock) can mount BEFORE that happens, e.g. a
 * hard refresh / deep-link straight into a diagram. Those hooks read
 * getSocket() once inside a mount effect; without a value to depend on, an
 * effect that saw getSocket() === null never re-runs when the socket later
 * connects, so the editor silently never joins the board room and co-editing
 * appears dead. This tiny store is that missing value: flip it true once the
 * socket instance exists and the dependent effects re-run and bind.
 *
 * "connected" here means "the singleton socket instance exists" — mirroring
 * the existing useSocketConnection `ready` semantics — not socket.io's own
 * `connected` flag. socket.io buffers .on()/.emit() until it actually
 * connects, so instance-existence is the correct gate for binding handlers.
 */
type SocketReadyStore = {
  connected: boolean;
  setConnected: (v: boolean) => void;
};

const useSocketReadyStore = create<SocketReadyStore>((set) => ({
  connected: false,
  // No-op guard: skip the state write (and the re-render it schedules) when
  // the value is unchanged.
  setConnected: (v) => set((s) => (s.connected === v ? s : { connected: v })),
}));

/** Reactive hook: re-renders the caller when socket readiness flips. */
export function useSocketReady(): boolean {
  return useSocketReadyStore((s) => s.connected);
}

/** Imperative setter for useSocketConnection (create → true, cleanup → false). */
export function setSocketConnected(v: boolean): void {
  useSocketReadyStore.getState().setConnected(v);
}

/**
 * The server refused this tab's sign-in on the live connection (spec 079,
 * T101): Clerk had no token to give, or a fresh one was refused too. The
 * live page says the session ended instead of "Reconnecting…". Cleared when
 * the socket connects again, or is dropped.
 */
type SocketAuthStore = { refused: boolean; setRefused: (v: boolean) => void };

const useSocketAuthStore = create<SocketAuthStore>((set) => ({
  refused: false,
  setRefused: (v) => set((s) => (s.refused === v ? s : { refused: v })),
}));

/** Reactive hook: whether the live connection's sign-in was refused. */
export function useSocketAuthRefused(): boolean {
  return useSocketAuthStore((s) => s.refused);
}

/** The same, outside React. */
export function socketAuthRefused(): boolean {
  return useSocketAuthStore.getState().refused;
}

export function setSocketAuthRefused(v: boolean): void {
  useSocketAuthStore.getState().setRefused(v);
}

/**
 * The server refused this tab's live connection for good (spec 079, T076 M4): not a member of the workspace, or a
 * demo session's token where demo sockets are off (production). No socket will come, so a page goes to ordinary
 * saving at once instead of waiting for one. Cleared when a new socket is made.
 */
type SocketRefusedStore = { refused: boolean; setRefused: (v: boolean) => void };

const useSocketRefusedStore = create<SocketRefusedStore>((set) => ({
  refused: false,
  setRefused: (v) => set((s) => (s.refused === v ? s : { refused: v })),
}));

/** Reactive hook: whether the live connection was refused for good. */
export function useSocketRefused(): boolean {
  return useSocketRefusedStore((s) => s.refused);
}

/** The same, outside React. */
export function socketRefused(): boolean {
  return useSocketRefusedStore.getState().refused;
}

export function setSocketRefused(v: boolean): void {
  useSocketRefusedStore.getState().setRefused(v);
}

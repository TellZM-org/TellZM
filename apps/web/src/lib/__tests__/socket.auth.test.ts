/**
 * Spec 079, Phase 7 fix round 2, I-A: the socket asks for a fresh session token
 * on every connection attempt; a refused token is tried again with a capped
 * backoff, a refused membership never, and then the socket is gone for good.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";

type Handler = (...args: unknown[]) => void;

class FakeIoSocket {
  connected = false;
  connects = 0;
  disconnects = 0;
  private handlers = new Map<string, Set<Handler>>();
  constructor(readonly options: { auth?: unknown }) {}
  on(event: string, handler: Handler) {
    const set = this.handlers.get(event) ?? new Set<Handler>();
    set.add(handler);
    this.handlers.set(event, set);
    return this;
  }
  off(event: string, handler: Handler) {
    this.handlers.get(event)?.delete(handler);
    return this;
  }
  fire(event: string, ...args: unknown[]) {
    for (const handler of Array.from(this.handlers.get(event) ?? [])) handler(...args);
  }
  connect() {
    this.connects += 1;
    return this;
  }
  disconnect() {
    this.disconnects += 1;
    this.connected = false;
    return this;
  }
  /** What the `auth` option gives for one attempt. */
  async authOnce(): Promise<unknown> {
    const auth = this.options.auth;
    if (typeof auth !== "function") return auth;
    return new Promise((resolve) => (auth as (cb: (data: unknown) => void) => void)(resolve));
  }
}

const made: FakeIoSocket[] = [];
vi.mock("socket.io-client", () => ({
  io: (_url: string, options: { auth?: unknown }) => {
    const socket = new FakeIoSocket(options);
    made.push(socket);
    return socket;
  },
}));

const { createSocket, disconnectSocket, getSocket, SOCKET_AUTH_RETRY_MS } = await import("../socket");
const { setSocketConnected, socketAuthRefused, socketRefused, useSocketReady } = await import("../socket-store");
const { socketAuthToken } = await import("../socket-token");

beforeEach(() => {
  vi.useFakeTimers();
  made.length = 0;
});

afterEach(() => {
  disconnectSocket();
  setSocketConnected(false);
  vi.useRealTimers();
});

function refused(message: string): Error {
  return new Error(message);
}

describe("I-A: the socket's token", () => {
  it("asks for a fresh token on every connection attempt", async () => {
    const tokens = ["t1", "t2", "t3"];
    const getToken = vi.fn(async () => tokens.shift() ?? null);
    createSocket(getToken, "ws-1");
    const socket = made[0]!;
    expect(await socket.authOnce()).toEqual({ token: "t1" });
    expect(await socket.authOnce()).toEqual({ token: "t2" });
    expect(getToken).toHaveBeenCalledTimes(2);
  });

  it("a refused token is tried again with a backoff, with a new token, until it is accepted", async () => {
    createSocket(async () => "fresh", "ws-1");
    const socket = made[0]!;
    socket.fire("connect_error", refused("UNAUTHORIZED"));
    expect(socket.connects).toBe(0);
    await vi.advanceTimersByTimeAsync(SOCKET_AUTH_RETRY_MS[0]!);
    expect(socket.connects).toBe(1);
    socket.fire("connect_error", refused("UNAUTHORIZED"));
    await vi.advanceTimersByTimeAsync(SOCKET_AUTH_RETRY_MS[1]!);
    expect(socket.connects).toBe(2);
    // Accepted: the next refusal starts from the first wait again.
    socket.fire("connect");
    socket.fire("connect_error", refused("UNAUTHORIZED"));
    await vi.advanceTimersByTimeAsync(SOCKET_AUTH_RETRY_MS[0]!);
    expect(socket.connects).toBe(3);
    // The same socket all along: everything bound to it stays bound.
    expect(getSocket()).toBe(socket);
  });

  it("the waits are capped", async () => {
    createSocket(async () => "fresh", "ws-1");
    const socket = made[0]!;
    const cap = SOCKET_AUTH_RETRY_MS[SOCKET_AUTH_RETRY_MS.length - 1]!;
    for (let i = 0; i < SOCKET_AUTH_RETRY_MS.length + 3; i++) {
      socket.fire("connect_error", refused("UNAUTHORIZED"));
      await vi.advanceTimersByTimeAsync(cap);
    }
    expect(socket.connects).toBe(SOCKET_AUTH_RETRY_MS.length + 3);
  });

  it("a refused membership makes one attempt only, and the socket is gone for good", async () => {
    createSocket(async () => "fresh", "ws-1");
    setSocketConnected(true);
    const socket = made[0]!;
    socket.fire("connect_error", refused("FORBIDDEN"));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(socket.connects).toBe(0);
    expect(getSocket()).toBeNull();
    expect(renderHook(() => useSocketReady()).result.current).toBe(false);
  });

  it("a refusal that is final (a refused membership, a refused demo token) says so until a new socket is made (T076 M4)", async () => {
    createSocket(async () => `demo:${"c".repeat(64)}`, "ws-1");
    const socket = made[0]!;
    await socket.authOnce();
    expect(socketRefused()).toBe(false);
    socket.fire("connect_error", refused("UNAUTHORIZED"));
    expect(getSocket()).toBeNull();
    expect(socketRefused()).toBe(true);
    createSocket(async () => "fresh", "ws-1");
    expect(socketRefused()).toBe(false);
    made[1]!.fire("connect_error", refused("FORBIDDEN"));
    expect(socketRefused()).toBe(true);
    // An expired session token is not final.
    createSocket(async () => "fresh", "ws-1");
    made[2]!.fire("connect_error", refused("UNAUTHORIZED"));
    expect(socketRefused()).toBe(false);
  });

  it("signing out stops the retries", async () => {
    createSocket(async () => "fresh", "ws-1");
    const socket = made[0]!;
    socket.fire("connect_error", refused("UNAUTHORIZED"));
    disconnectSocket();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(socket.connects).toBe(0);
  });

  it("no token (signed out meanwhile): nothing more is tried", async () => {
    createSocket(async () => null, "ws-1");
    const socket = made[0]!;
    expect(await socket.authOnce()).toEqual({ token: "" });
    socket.fire("connect_error", refused("UNAUTHORIZED"));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(socket.connects).toBe(0);
  });

  it("a membership check the server could not make (UNAVAILABLE) is tried again on the same backoff, the same socket (N4)", async () => {
    createSocket(async () => "fresh", "ws-1");
    setSocketConnected(true);
    const socket = made[0]!;
    socket.fire("connect_error", refused("UNAVAILABLE"));
    expect(getSocket()).toBe(socket);
    await vi.advanceTimersByTimeAsync(SOCKET_AUTH_RETRY_MS[0]!);
    expect(socket.connects).toBe(1);
    socket.fire("connect_error", refused("UNAVAILABLE"));
    await vi.advanceTimersByTimeAsync(SOCKET_AUTH_RETRY_MS[1]!);
    expect(socket.connects).toBe(2);
    expect(renderHook(() => useSocketReady()).result.current).toBe(true);
  });
});

describe("T101: an ended sign-in on the live connection", () => {
  it("a refusal with no token to send says the sign-in ended; connecting again clears it", async () => {
    createSocket(async () => null, "ws-1");
    const socket = made[0]!;
    await socket.authOnce();
    expect(socketAuthRefused()).toBe(false);
    socket.fire("connect_error", refused("UNAUTHORIZED"));
    expect(socketAuthRefused()).toBe(true);
    socket.fire("connect");
    expect(socketAuthRefused()).toBe(false);
  });

  it("one refused token is not yet an ended sign-in (it may just have expired); a second in a row is", async () => {
    createSocket(async () => "fresh", "ws-1");
    const socket = made[0]!;
    await socket.authOnce();
    socket.fire("connect_error", refused("UNAUTHORIZED"));
    expect(socketAuthRefused()).toBe(false);
    await vi.advanceTimersByTimeAsync(SOCKET_AUTH_RETRY_MS[0]!);
    socket.fire("connect_error", refused("UNAUTHORIZED"));
    expect(socketAuthRefused()).toBe(true);
  });

  it("a refused membership or an unavailable check is not an ended sign-in; dropping the socket clears it", async () => {
    createSocket(async () => "fresh", "ws-1");
    const socket = made[0]!;
    socket.fire("connect_error", refused("UNAVAILABLE"));
    expect(socketAuthRefused()).toBe(false);
    socket.fire("connect_error", refused("UNAUTHORIZED"));
    socket.fire("connect_error", refused("UNAUTHORIZED"));
    expect(socketAuthRefused()).toBe(true);
    disconnectSocket();
    expect(socketAuthRefused()).toBe(false);
  });

  it("with no token, the tab getting the focus back tries again (the person may have signed in elsewhere)", async () => {
    let token: string | null = null;
    createSocket(async () => token, "ws-1");
    const socket = made[0]!;
    await socket.authOnce();
    socket.fire("connect_error", refused("UNAUTHORIZED"));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(socket.connects).toBe(0);
    token = "fresh";
    window.dispatchEvent(new Event("focus"));
    expect(socket.connects).toBe(1);
    disconnectSocket();
    window.dispatchEvent(new Event("focus"));
    expect(socket.connects).toBe(1);
  });

  it("the token of another person than the socket's is never sent", async () => {
    const encode = (value: unknown) => btoa(JSON.stringify(value)).replace(/=+$/, "");
    const jwt = (sub: string) => `${encode({ alg: "RS256" })}.${encode({ sub })}.sig`;
    expect(await socketAuthToken(async () => jwt("user_1"), "user_1")).toBe(jwt("user_1"));
    expect(await socketAuthToken(async () => jwt("user_2"), "user_1")).toBeNull();
    expect(await socketAuthToken(async () => "opaque", "user_1")).toBeNull();
    expect(await socketAuthToken(async () => "opaque")).toBe("opaque");
  });
});

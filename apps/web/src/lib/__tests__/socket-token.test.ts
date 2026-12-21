/**
 * Spec 079 T070: which token the live connection sends. A signed-in person's
 * Clerk token always; a stored demo token (as `demo:<token>`) only when there
 * is no Clerk token, so a demo session can co-edit where the server accepts
 * demo sockets (UAT, DEMO_COMPANION_ENABLED=1). A refused demo token is not
 * tried again: where the server does not accept demo sockets (production) a
 * demo visitor's page makes one attempt and then stays on REST.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (...args: unknown[]) => void;

class FakeIoSocket {
  connected = false;
  connects = 0;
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
    this.connected = false;
    return this;
  }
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

const { socketAuthToken } = await import("../socket-token");
const { createSocket, disconnectSocket, getSocket, SOCKET_AUTH_RETRY_MS } = await import("../socket");
const { setDemoToken, clearDemoToken } = await import("../api-client");

beforeEach(() => {
  made.length = 0;
  clearDemoToken();
});

afterEach(() => {
  disconnectSocket();
  clearDemoToken();
  vi.useRealTimers();
});

describe("socketAuthToken", () => {
  it("a Clerk token wins, even with a demo token stored", async () => {
    setDemoToken("d".repeat(64));
    expect(await socketAuthToken(async () => "clerk-jwt")).toBe("clerk-jwt");
  });

  it("nobody signed in to Clerk and a stored demo token → demo:<token>", async () => {
    setDemoToken("d".repeat(64));
    expect(await socketAuthToken(null)).toBe(`demo:${"d".repeat(64)}`);
  });

  it("signed in, Clerk gives no token (null, empty or a failure), a stale demo token stored → null: never the demo token", async () => {
    setDemoToken("e".repeat(64));
    const failing = async (): Promise<string | null> => {
      throw new Error("clerk down");
    };
    expect(await socketAuthToken(async () => null)).toBeNull();
    expect(await socketAuthToken(async () => "")).toBeNull();
    expect(await socketAuthToken(failing)).toBeNull();
  });

  it("nobody signed in and no demo token → null (no socket)", async () => {
    expect(await socketAuthToken(null)).toBeNull();
  });
});

describe("a demo socket", () => {
  it("sends demo:<token> in the handshake", async () => {
    setDemoToken("a".repeat(64));
    createSocket(() => socketAuthToken(null), "ws-1");
    expect(await made[0]!.authOnce()).toEqual({ token: `demo:${"a".repeat(64)}` });
  });

  it("refused (the server does not accept demo sockets): one attempt only, the socket is dropped", async () => {
    vi.useFakeTimers();
    setDemoToken("a".repeat(64));
    createSocket(() => socketAuthToken(null), "ws-1");
    const socket = made[0]!;
    await socket.authOnce();
    socket.fire("connect_error", new Error("UNAUTHORIZED"));
    await vi.advanceTimersByTimeAsync(SOCKET_AUTH_RETRY_MS[SOCKET_AUTH_RETRY_MS.length - 1]! * 3);
    expect(socket.connects).toBe(0);
    expect(getSocket()).toBeNull();
  });

  it("control: a refused Clerk token is still tried again", async () => {
    vi.useFakeTimers();
    createSocket(async () => "clerk-jwt", "ws-1");
    const socket = made[0]!;
    await socket.authOnce();
    socket.fire("connect_error", new Error("UNAUTHORIZED"));
    await vi.advanceTimersByTimeAsync(SOCKET_AUTH_RETRY_MS[0]!);
    expect(socket.connects).toBe(1);
  });
});

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Reply = { status: number; body: unknown; headers?: Record<string, string> } | "offline";

const jwt = (sub: string, n = 0) => `h.${btoa(JSON.stringify({ sub, n })).replace(/=+$/, "")}.s`;
const tokenFor = (sub: string, n = 0): Reply => ({
  status: 200,
  body: { success: true, data: { token: jwt(sub, n), expiresAt: "2000-01-01T00:00:00Z" } },
});
const NO_SESSION: Reply = { status: 401, body: { success: false, error: { code: "AUTH_NO_SESSION", message: "" } } };
const OK: Reply = { status: 200, body: { success: true, data: { signedOut: true } } };

/** The other tabs: what this tab says is kept, and `say` makes another tab speak. */
class FakeChannel {
  static current: FakeChannel | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  said: unknown[] = [];
  constructor() {
    FakeChannel.current = this;
  }
  postMessage(message: unknown) {
    this.said.push(message);
  }
}
const say = (message: string) => FakeChannel.current?.onmessage?.({ data: message });

let replies: Array<Reply | Promise<Reply>>;
let calls: string[];
let assign: ReturnType<typeof vi.fn>;
/** Every test loads the module anew, but the document is the same: the listeners are taken off after each. */
let onVisibility: EventListener[];

function openPage(path: string) {
  const url = new URL(path, "https://app.example.test");
  vi.stubGlobal("location", { pathname: url.pathname, search: url.search, hash: url.hash, origin: url.origin, assign });
}

async function start() {
  vi.resetModules();
  const session = await import("../session");
  const seen: string[] = [];
  session.subscribeSession(() => {
    const now = session.getSession();
    seen.push(now.kind === "signed-in" ? now.userId : now.kind);
  });
  await vi.advanceTimersByTimeAsync(0);
  return { ...session, seen };
}

const tokenCalls = () => calls.filter((url) => url.endsWith("/auth/token")).length;

function leaveFor(ms: number) {
  const visibility = vi.spyOn(document, "visibilityState", "get");
  visibility.mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  vi.setSystemTime(Date.now() + ms);
  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
  replies = [];
  calls = [];
  assign = vi.fn();
  onVisibility = [];
  const add = document.addEventListener.bind(document);
  vi.spyOn(document, "addEventListener").mockImplementation((type: string, listener: EventListenerOrEventListenerObject) => {
    if (typeof listener === "function") onVisibility.push(listener);
    add(type, listener);
  });
  openPage("/acme/tasks?view=board#t1");
  vi.stubGlobal("BroadcastChannel", FakeChannel);
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(url);
    const reply = await (replies.shift() ?? "offline");
    if (reply === "offline") throw new TypeError("Failed to fetch");
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: reply.headers });
  });
});

afterEach(() => {
  onVisibility.forEach((listener) => document.removeEventListener("visibilitychange", listener));
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the first answer", () => {
  it("signs the tab in; the token is kept nowhere but in memory", async () => {
    replies = [tokenFor("local_a")];
    const { getSession, getToken } = await start();
    expect(getSession()).toEqual({ kind: "signed-in", userId: "local_a" });
    expect(await getToken()).toBe(jwt("local_a"));
    expect(localStorage.length + sessionStorage.length).toBe(0);
    expect(document.cookie).toBe("");
  });

  it("no session on a private page leaves for the sign-in page, with the way back", async () => {
    replies = [NO_SESSION];
    const { getSession, getToken } = await start();
    expect(getSession().kind).toBe("signed-out");
    expect(assign).toHaveBeenCalledWith(`/sign-in?redirect_url=${encodeURIComponent("/acme/tasks?view=board#t1")}`);
    expect(await getToken()).toBeNull();
  });

  it("no session on a public page stays there", async () => {
    openPage("/sign-in/forgot");
    replies = [NO_SESSION];
    expect((await start()).getSession().kind).toBe("signed-out");
    expect(assign).not.toHaveBeenCalled();
  });

  it.each<[string, Reply]>([
    ["no connection", "offline"],
    ["a server error", { status: 500, body: {} }],
    ["too many requests", { status: 429, body: { success: false, error: { code: "RATE_LIMITED" } } }],
    ["another 401", { status: 401, body: { success: false, error: { code: "UNAUTHORIZED" } } }],
    ["a refused origin", { status: 403, body: { success: false, error: { code: "AUTH_WRONG_ORIGIN" } } }],
  ])("%s is not a sign-out: it asks again", async (_name, reply) => {
    replies = [reply, tokenFor("local_a")];
    const { getSession } = await start();
    expect(getSession().kind).toBe("loading");
    await vi.advanceTimersByTimeAsync(500);
    expect(getSession().kind).toBe("signed-in");
    expect(assign).not.toHaveBeenCalled();
  });
});

describe("a token for a request", () => {
  it("is used for 45 seconds and then renewed by one request for everybody, without a redraw", async () => {
    replies = [tokenFor("local_a", 1), tokenFor("local_a", 2)];
    const { getToken, seen } = await start();
    vi.setSystemTime(Date.now() + 44_000);
    expect(await getToken()).toBe(jwt("local_a", 1));
    vi.setSystemTime(Date.now() + 2_000);
    expect(await Promise.all([getToken(), getToken(), getToken()])).toEqual(Array(3).fill(jwt("local_a", 2)));
    expect(tokenCalls()).toBe(2);
    expect(seen).toEqual(["local_a"]);
  });

  it("is renewed when the clock was set back", async () => {
    replies = [tokenFor("local_a", 1), tokenFor("local_a", 2)];
    const { getToken } = await start();
    vi.setSystemTime(Date.now() - 3_600_000);
    expect(await getToken()).toBe(jwt("local_a", 2));
  });

  it("tries twice when the server cannot be reached, then rejects, and the person stays signed in", async () => {
    replies = [tokenFor("local_a")];
    const { getToken, getSession } = await start();
    vi.setSystemTime(Date.now() + 60_000);
    const failed = expect(getToken()).rejects.toThrow("Could not reach the server");
    await vi.advanceTimersByTimeAsync(500);
    await failed;
    expect(tokenCalls()).toBe(3);
    expect(getSession().kind).toBe("signed-in");
  });

  it("a session that ended elsewhere sends a private page to the sign-in page, once", async () => {
    replies = [tokenFor("local_a"), NO_SESSION];
    const { getToken } = await start();
    vi.setSystemTime(Date.now() + 60_000);
    expect(await Promise.all([getToken(), getToken()])).toEqual([null, null]);
    expect(assign).toHaveBeenCalledTimes(1);
  });
});

describe("signing out", () => {
  it("tells the other tabs, and a late answer does not sign the tab in again", async () => {
    replies = [tokenFor("local_a")];
    const { getToken, signOut, getSession } = await start();
    vi.setSystemTime(Date.now() + 60_000);
    let late: (reply: Reply) => void = () => undefined;
    replies = [new Promise<Reply>((resolve) => (late = resolve)), OK];
    const pending = getToken();
    await signOut();
    late(tokenFor("local_a", 2));
    expect(await pending).toBeNull();
    expect(getSession().kind).toBe("signed-out");
    expect(FakeChannel.current?.said).toEqual(["signed-out"]);
    expect(assign).not.toHaveBeenCalled(); // the caller chooses where to go
  });

  it("that failed changes nothing: not here, not in other tabs, and a later end of the session still leaves", async () => {
    replies = [tokenFor("local_a"), "offline", NO_SESSION];
    const { getToken, signOut, getSession } = await start();
    await expect(signOut()).rejects.toThrow();
    expect(getSession().kind).toBe("signed-in");
    expect(FakeChannel.current?.said).toEqual([]);
    vi.setSystemTime(Date.now() + 60_000);
    await getToken();
    expect(assign).toHaveBeenCalledTimes(1);
  });
});

describe("other tabs", () => {
  it("a sign-out there ends the session here", async () => {
    replies = [tokenFor("local_a")];
    const { getSession } = await start();
    say("signed-out");
    expect(getSession().kind).toBe("signed-out");
    expect(assign).toHaveBeenCalledTimes(1);
  });

  it("another person signing in there: the old token is not used again and the new person is reported", async () => {
    replies = [tokenFor("local_a"), tokenFor("local_b")];
    const { getToken, seen } = await start();
    say("signed-in");
    expect(await getToken()).toBe(jwt("local_b"));
    expect(seen).toEqual(["local_a", "local_b"]);
  });

  it("a sign-in there signs in a tab that waits on the sign-in page", async () => {
    openPage("/sign-in");
    replies = [NO_SESSION, tokenFor("local_a")];
    const { getSession } = await start();
    say("signed-in");
    await vi.advanceTimersByTimeAsync(0);
    expect(getSession()).toEqual({ kind: "signed-in", userId: "local_a" });
  });

  it("a tab that comes back after a minute asks again, after a moment it does not", async () => {
    replies = [tokenFor("local_a"), NO_SESSION];
    const { getSession } = await start();
    leaveFor(10_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(tokenCalls()).toBe(1);
    leaveFor(61_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(getSession().kind).toBe("signed-out");
  });

  it("works in a browser without BroadcastChannel", async () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    replies = [tokenFor("local_a"), OK];
    const { signOut, getSession } = await start();
    await signOut();
    expect(getSession().kind).toBe("signed-out");
  });
});

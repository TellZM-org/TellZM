// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({
  state: { kind: "loading" } as { kind: string; userId?: string },
  listeners: new Set<() => void>(),
  signOut: vi.fn(),
}));
vi.mock("../local-auth/session", () => ({
  subscribeSession: (listener: () => void) => {
    session.listeners.add(listener);
    return () => session.listeners.delete(listener);
  },
  getSession: () => session.state,
  getServerSession: () => session.state,
  getToken: async () => `token-of-${session.state.userId}`,
  signOut: session.signOut,
}));
const toast = vi.hoisted(() => vi.fn());
vi.mock("../../components/ui/Toast", () => ({ useToast: () => ({ toast }) }));

import { useAuth, useSignOut, useUser } from "../auth";

const become = (state: typeof session.state) =>
  act(async () => {
    session.state = state;
    session.listeners.forEach((listener) => listener());
  });

const seenUsers = new Set<unknown>();
let renders = 0;
function Who() {
  const auth = useAuth();
  const { isLoaded, isSignedIn, user } = useUser();
  const signOut = useSignOut();
  renders += 1;
  if (user) seenUsers.add(user);
  return (
    <button type="button" onClick={() => void signOut({ redirectUrl: "/bye" })}>
      {JSON.stringify({ id: auth.userId, isLoaded, isSignedIn, name: user?.firstName, all: user?.fullName })}
    </button>
  );
}
const shown = () => JSON.parse(screen.getByRole("button").textContent ?? "{}") as Record<string, unknown>;

let names: Record<string, string | null>;
beforeEach(() => {
  names = { local_a: "Sara Ali Noor", local_b: null };
  renders = 0;
  seenUsers.clear();
  session.state = { kind: "loading" };
  toast.mockReset();
  session.signOut.mockReset();
  vi.stubGlobal("fetch", async (_url: string, init: { headers: { Authorization: string } }) => {
    const who = init.headers.Authorization.replace("Bearer token-of-", "");
    const data = { id: "db", clerkId: who, email: `${who}@example.test`, name: names[who], avatarUrl: null };
    return new Response(JSON.stringify({ success: true, data }), { status: 200 });
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("community auth hooks", () => {
  it("say nothing while loading, also on the server", () => {
    expect(renderToString(<Who />)).toContain("isLoaded");
    render(<Who />);
    expect(shown()).toEqual({ isLoaded: false, isSignedIn: false });
  });

  it("give the person and the name; the user object stays the same and nothing redraws for ever", async () => {
    render(<Who />);
    await become({ kind: "signed-in", userId: "local_a" });
    await waitFor(() => expect(shown()["isLoaded"]).toBe(true));
    expect(shown()).toEqual({ id: "local_a", isLoaded: true, isSignedIn: true, name: "Sara", all: "Sara Ali Noor" });
    expect(renders).toBeLessThan(8);
    expect(seenUsers.size).toBe(1);
  });

  it("never show the person before, and follow a person without a name and a sign-out", async () => {
    render(<Who />);
    await become({ kind: "signed-in", userId: "local_a" });
    await waitFor(() => expect(shown()["name"]).toBe("Sara"));
    const before = seenUsers.size;
    await become({ kind: "signed-in", userId: "local_b" });
    await waitFor(() => expect(shown()["isLoaded"]).toBe(true));
    expect(shown()).toEqual({ id: "local_b", isLoaded: true, isSignedIn: true, name: null, all: null });
    expect(seenUsers.size).toBe(before + 1);
    await become({ kind: "signed-out" });
    expect(shown()).toEqual({ id: null, isLoaded: true, isSignedIn: false });
  });

  it("a failed sign-out says so and stays on the page", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { assign });
    render(<Who />);
    session.signOut.mockRejectedValueOnce(new Error("offline"));
    await act(async () => screen.getByRole("button").click());
    expect(toast).toHaveBeenCalledWith("error", expect.stringContaining("still signed in"));
    expect(assign).not.toHaveBeenCalled();
    await act(async () => screen.getByRole("button").click());
    expect(assign).toHaveBeenCalledWith("/bye");
  });
});

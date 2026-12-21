/**
 * Who the page editor works for (spec 079, found in Phase 14): a demo visitor is nobody at Clerk, but their stored
 * demo session is someone. With the owner left `null`, a live page never joined (the body stayed blank) and a REST
 * saver was suspended, so a demo visitor could neither open nor save a page.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render } from "@testing-library/react";
import { SessionTokenBridge } from "../providers";
import { clearDemoToken, setDemoToken } from "../api-client";
import { sessionOwner } from "../session-owner";

let auth: { userId: string | null | undefined; isSignedIn: boolean | undefined } = { userId: undefined, isSignedIn: undefined };
vi.mock("@edition/auth", () => ({
  useAuth: () => ({ getToken: async () => null, isLoaded: auth.userId !== undefined, ...auth }),
}));

beforeEach(() => {
  clearDemoToken();
});

describe("SessionTokenBridge: the session owner", () => {
  it("signed out with a stored demo token: the demo session owns the page work", () => {
    setDemoToken("d".repeat(64));
    auth = { userId: null, isSignedIn: false };
    render(<SessionTokenBridge />);
    expect(typeof sessionOwner()).toBe("string");
    expect(sessionOwner()).not.toBe("d".repeat(64));
  });

  it("signed out without a demo token: nobody", () => {
    auth = { userId: null, isSignedIn: false };
    render(<SessionTokenBridge />);
    expect(sessionOwner()).toBeNull();
  });

  it("signed in with a stale demo token: the Clerk user, never the demo session", () => {
    setDemoToken("e".repeat(64));
    auth = { userId: "user_1", isSignedIn: true };
    render(<SessionTokenBridge />);
    expect(sessionOwner()).toBe("user_1");
  });
});

/** Fresh copies of the bridge, the owner store, the savers and the API client: module state starts empty. */
async function freshModules() {
  vi.resetModules();
  const providers = await import("../providers");
  const owner = await import("../session-owner");
  const savers = await import("../../components/pages/doc/saverRegistry");
  const client = await import("../api-client");
  return { ...providers, ...owner, ...savers, ...client };
}

const page = (text: string) => ({ type: "doc" as const, content: [{ type: "paragraph", attrs: { blockId: "p1" }, content: [{ type: "text", text }] }] });

describe("SessionTokenBridge: a tab that has had a signed-in person (Phase 14 fix round 1, I1)", () => {
  it("keeps that person's unsaved text when nobody is signed in and a demo token is stored, and sends it when they return", async () => {
    vi.useFakeTimers();
    try {
      const m = await freshModules();
      m.clearDemoToken();
      const sentAs: Array<string | null | undefined> = [];
      auth = { userId: "user_1", isSignedIn: true };
      const first = render(<m.SessionTokenBridge />);
      expect(m.sessionOwner()).toBe("user_1");

      const edited = page("Hello!");
      const saver = m.createSaver({
        pageId: "page-i1",
        initialDoc: page("Hello"),
        baseVersion: 1,
        send: async () => {
          sentAs.push(m.sessionOwner());
          return { version: 2 };
        },
      });
      m.attachSaver(saver, { document: () => edited, giveNewIds: () => null });
      // The session ends (expiry, or a remount after it) while another tab has stored a demo token.
      first.unmount();
      m.setDemoToken("f".repeat(64));
      auth = { userId: null, isSignedIn: false };
      const second = render(<m.SessionTokenBridge />);
      saver.onDocChange(edited);
      await vi.advanceTimersByTimeAsync(15_000);

      expect(m.sessionOwner()).toBeNull();
      expect(sentAs).toEqual([]);
      expect(saver.getSnapshot().pending).toBe(true);
      expect(m.trackedSaverCount()).toBe(1);

      // The same person is back: the text is sent, as them.
      second.unmount();
      auth = { userId: "user_1", isSignedIn: true };
      render(<m.SessionTokenBridge />);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(sentAs).toEqual(["user_1"]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("SessionTokenBridge: another tab replaces the demo token (Phase 14 fix round 1, M1)", () => {
  it("the new demo session becomes the owner, so the previous one's pending work is never sent as it", async () => {
    const m = await freshModules();
    m.setDemoToken("a".repeat(64));
    auth = { userId: null, isSignedIn: false };
    render(<m.SessionTokenBridge />);
    const before = m.sessionOwner();
    expect(typeof before).toBe("string");
    // Another tab of the same browser started another demo session.
    window.localStorage.setItem("axon.demo.token", "b".repeat(64));
    window.dispatchEvent(new StorageEvent("storage", { key: "axon.demo.token" }));
    const after = m.sessionOwner();
    expect(typeof after).toBe("string");
    expect(after).not.toBe(before);
    // And when it is cleared there, nobody owns the work here.
    window.localStorage.removeItem("axon.demo.token");
    window.dispatchEvent(new StorageEvent("storage", { key: "axon.demo.token" }));
    expect(m.sessionOwner()).toBeNull();
  });
});

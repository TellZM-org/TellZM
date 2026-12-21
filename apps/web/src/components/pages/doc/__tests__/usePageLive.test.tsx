/**
 * T041: which way the page is edited (live or REST), and the provider's life.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider, notifyManager } from "@tanstack/react-query";
import type { ReactNode } from "react";
import * as Y from "yjs";
import { FakeSocket, ackUpdate, joinOk, serverDoc } from "./liveHarness";
import { setSocketConnected, setSocketRefused } from "../../../../lib/socket-store";
import { setSessionOwner } from "../../../../lib/session-owner";
import { FIRST_JOIN_MS, LIVE_GIVE_UP_MS, SOCKET_WAIT_MS, anyLiveUnconfirmed, usePageLive } from "../usePageLive";
import { confirmDiscardingUnsavedWork } from "../../../../lib/unsaved-work";
import { answerQuestion, currentQuestion } from "../../../../lib/question";

const live: { socket: FakeSocket | null } = { socket: null };
vi.mock("../../../../lib/socket", () => ({ getSocket: () => live.socket }));

const me = { id: "db-user-1", name: "Amal", email: "amal@example.com" };
vi.mock("../../../../lib/api-client", () => ({ api: { get: () => Promise.reject(new Error("offline")) } }));

const PAGE = "page-1";

let qc: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

async function advance(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  notifyManager.setScheduler((cb) => cb());
  qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  qc.setQueryData(["me"], me);
  vi.stubEnv("NEXT_PUBLIC_REALTIME_ENABLED", "true");
  setSessionOwner("clerk-1");
  live.socket = new FakeSocket();
  setSocketConnected(true);
});

afterEach(() => {
  cleanup();
  setSocketConnected(false);
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

describe("usePageLive (T041)", () => {
  it("is REST, with no join, when the flag is not on", async () => {
    vi.stubEnv("NEXT_PUBLIC_REALTIME_ENABLED", "");
    const { result } = renderHook(() => usePageLive(PAGE, true), { wrapper });
    await advance(10_000);
    expect(result.current.mode).toBe("rest");
    expect(result.current.provider).toBeNull();
    expect(live.socket?.of("page:join")).toHaveLength(0);
  });

  it("is REST, with no join, while the caller does not allow live", async () => {
    const { result } = renderHook(() => usePageLive(PAGE, false), { wrapper });
    await advance(10_000);
    expect(result.current.mode).toBe("rest");
    expect(live.socket?.of("page:join")).toHaveLength(0);
  });

  it("is pending until the join is answered, then live with the provider", async () => {
    const { result } = renderHook(() => usePageLive(PAGE, true), { wrapper });
    await advance();
    expect(result.current.mode).toBe("pending");
    expect(live.socket?.of("page:join")).toHaveLength(1);
    act(() => joinOk(live.socket!, serverDoc()));
    await advance();
    expect(result.current.mode).toBe("live");
    expect(result.current.provider).not.toBeNull();
    expect(result.current.state).toMatchObject({ canEdit: true, save: "saved" });
  });

  it("is REST when no socket comes in time", async () => {
    live.socket = null;
    setSocketConnected(false);
    const { result } = renderHook(() => usePageLive(PAGE, true), { wrapper });
    await advance(SOCKET_WAIT_MS - 1);
    expect(result.current.mode).toBe("pending");
    await advance(1);
    expect(result.current.mode).toBe("rest");
  });

  it("is REST at once when the socket was refused for good (a demo visitor where demo sockets are off, T076 M4)", async () => {
    live.socket = null;
    setSocketConnected(false);
    setSocketRefused(true);
    try {
      const { result } = renderHook(() => usePageLive(PAGE, true), { wrapper });
      await advance();
      expect(result.current.mode).toBe("rest");
    } finally {
      setSocketRefused(false);
    }
  });

  it("is REST when the first join is not answered in time (the server's live layer is off)", async () => {
    live.socket!.connected = false;
    const { result } = renderHook(() => usePageLive(PAGE, true), { wrapper });
    await advance(FIRST_JOIN_MS - 1);
    expect(result.current.mode).toBe("pending");
    await advance(1);
    expect(result.current.mode).toBe("rest");
    expect(result.current.refused).toBeNull();
  });

  it("limit and full: REST, read-only, with the reason", async () => {
    for (const reason of ["limit", "full"] as const) {
      live.socket = new FakeSocket();
      const { result, unmount } = renderHook(() => usePageLive(PAGE, true), { wrapper });
      await advance();
      act(() => live.socket!.last("page:join").ack?.({ ok: false, reason }));
      await advance();
      expect(result.current.mode).toBe("rest");
      expect(result.current.refused).toEqual({ reason });
      unmount();
    }
  });

  it("a bare refusal falls back to the REST load", async () => {
    const { result } = renderHook(() => usePageLive(PAGE, true), { wrapper });
    await advance();
    act(() => live.socket!.last("page:join").ack?.({ ok: false }));
    await advance();
    expect(result.current.mode).toBe("rest");
    expect(result.current.refused).toEqual({});
  });

  it("another person signing in ends the provider before it sends anything more", async () => {
    const { result } = renderHook(() => usePageLive(PAGE, true), { wrapper });
    await advance();
    act(() => joinOk(live.socket!, serverDoc()));
    await advance();
    const provider = result.current.provider!;
    const doc = provider.doc;
    const fragment = doc.getXmlFragment("default");
    act(() => setSessionOwner("clerk-2"));
    expect(live.socket!.last("page:leave").payload).toEqual({ pageId: PAGE });
    // An edit of the earlier person's document after the change is never sent.
    doc.transact(() => fragment.insert(0, [new Y.XmlElement("paragraph")]));
    expect(live.socket!.of("page:update")).toHaveLength(0);
    await advance();
    expect(result.current.provider).not.toBe(provider);
  });

  it("a page disconnected with changes not acknowledged stays live, Offline, however long; the reconnect sends them (C3)", async () => {
    const { result } = renderHook(() => usePageLive(PAGE, true), { wrapper });
    const server = serverDoc();
    await advance();
    act(() => joinOk(live.socket!, server));
    await advance();
    const provider = result.current.provider!;
    act(() => live.socket!.drop());
    await advance();
    const p = provider.doc.getXmlFragment("default").get(0) as Y.XmlElement;
    const t = p.get(0) as Y.XmlText;
    act(() => provider.doc.transact(() => t.insert(t.length, " typed offline")));
    await advance(LIVE_GIVE_UP_MS * 4);
    expect(result.current.mode).toBe("live");
    expect(result.current.state?.save).toBe("offline");
    expect(result.current.carry).toBeNull();
    act(() => live.socket!.reconnect());
    act(() => joinOk(live.socket!, server));
    await advance();
    expect(result.current.mode).toBe("live");
    const sent = live.socket!.of("page:update");
    expect(sent).toHaveLength(1);
    Y.applyUpdate(server, sent[0]!.payload["update"] as Uint8Array);
    expect(server.getXmlFragment("default").toString()).toContain("hello typed offline");
  });

  it("T104: the app's sign-out asks first while a live page has changes not acknowledged; cancelling keeps them, confirming drops them", async () => {
    const { result } = renderHook(() => usePageLive(PAGE, true), { wrapper });
    const server = serverDoc();
    await advance();
    act(() => joinOk(live.socket!, server));
    await advance();
    const provider = result.current.provider!;
    /** Answers the question the sign-out asks (the app's question dialog, T102). */
    const answering = (yes: boolean) => {
      const shown = currentQuestion();
      if (shown === null) throw new Error("no question");
      answerQuestion(shown.id, yes);
    };
    // Providers of earlier tests in this file are still open with changes of their own: dropped first.
    const earlier = confirmDiscardingUnsavedWork();
    if (currentQuestion() !== null) answering(true);
    await earlier;
    // Nothing unacknowledged: no question.
    await expect(confirmDiscardingUnsavedWork()).resolves.toBe(true);
    expect(currentQuestion()).toBeNull();

    const p = provider.doc.getXmlFragment("default").get(0) as Y.XmlElement;
    const t = p.get(0) as Y.XmlText;
    act(() => provider.doc.transact(() => t.insert(t.length, " not yet stored")));
    expect(anyLiveUnconfirmed()).toBe(true);
    const kept = confirmDiscardingUnsavedWork();
    answering(false);
    await expect(kept).resolves.toBe(false);
    expect(anyLiveUnconfirmed()).toBe(true);
    const dropped = confirmDiscardingUnsavedWork();
    answering(true);
    await expect(dropped).resolves.toBe(true);
    // Dropped: leaving does not ask again.
    expect(anyLiveUnconfirmed()).toBe(false);
  });

  it("a page disconnected too long with nothing unacknowledged goes to REST, handing nothing over", async () => {
    const { result } = renderHook(() => usePageLive(PAGE, true), { wrapper });
    await advance();
    act(() => joinOk(live.socket!, serverDoc()));
    await advance();
    act(() => live.socket!.drop());
    await advance(LIVE_GIVE_UP_MS - 1);
    expect(result.current.mode).toBe("live");
    await advance(1);
    expect(result.current.mode).toBe("rest");
    expect(result.current.carry).toBeNull();
  });

  it("the socket gone for good hands over the document before and after the changes not acknowledged (C3)", async () => {
    const { result, rerender } = renderHook(() => usePageLive(PAGE, true), { wrapper });
    await advance();
    act(() => joinOk(live.socket!, serverDoc()));
    await advance();
    const provider = result.current.provider!;
    act(() => live.socket!.drop());
    const p = provider.doc.getXmlFragment("default").get(0) as Y.XmlElement;
    const t = p.get(0) as Y.XmlText;
    act(() => provider.doc.transact(() => t.insert(t.length, " typed offline")));
    live.socket = null;
    act(() => setSocketConnected(false));
    rerender();
    await advance();
    expect(result.current.mode).toBe("rest");
    expect(JSON.stringify(result.current.carry?.base)).toContain('"hello"');
    expect(JSON.stringify(result.current.carry?.base)).not.toContain("typed offline");
    expect(JSON.stringify(result.current.carry?.mine)).toContain("hello typed offline");
  });

  it("the socket going away with nothing unacknowledged hands nothing over", async () => {
    const { result, rerender } = renderHook(() => usePageLive(PAGE, true), { wrapper });
    await advance();
    act(() => joinOk(live.socket!, serverDoc()));
    await advance();
    live.socket = null;
    act(() => setSocketConnected(false));
    rerender();
    await advance(SOCKET_WAIT_MS);
    expect(result.current.mode).toBe("rest");
    expect(result.current.carry).toBeNull();
  });

  it("T084 round 4: the page's editor gone and back while the server restarts goes on with the provider that holds the unsent text", async () => {
    const first = renderHook(() => usePageLive(PAGE, true), { wrapper });
    const server = serverDoc();
    await advance();
    act(() => joinOk(live.socket!, server));
    await advance();
    const provider = first.result.current.provider!;
    act(() => live.socket!.drop());
    const p = provider.doc.getXmlFragment("default").get(0) as Y.XmlElement;
    const t = p.get(0) as Y.XmlText;
    act(() => provider.doc.transact(() => t.insert(t.length, " typed while it was down")));
    // The editor leaves the screen (the page's route showed something else for a moment) and comes back.
    first.unmount();
    expect(provider.hasUnconfirmedChanges()).toBe(true);
    const second = renderHook(() => usePageLive(PAGE, true), { wrapper });
    await advance();
    // Live at once, with the same document: the unsent text is on the screen, Offline, and leaving asks.
    expect(second.result.current.mode).toBe("live");
    expect(second.result.current.provider).toBe(provider);
    expect(second.result.current.state).toMatchObject({ save: "offline", canEdit: true });
    expect(anyLiveUnconfirmed()).toBe(true);
    // The wait for a first join does not apply to it: however long the server is away, it stays live.
    await advance(FIRST_JOIN_MS * 3);
    expect(second.result.current.mode).toBe("live");
    expect(second.result.current.carry).toBeNull();
    act(() => live.socket!.reconnect());
    act(() => joinOk(live.socket!, server));
    await advance();
    const sent = live.socket!.of("page:update");
    expect(sent).toHaveLength(1);
    Y.applyUpdate(server, sent[0]!.payload["update"] as Uint8Array);
    expect(server.getXmlFragment("default").toString()).toContain("hello typed while it was down");
    act(() => ackUpdate(live.socket!, sent[0]!));
    await advance();
    expect(second.result.current.mode).toBe("live");
    expect(second.result.current.state).toMatchObject({ save: "saved", phase: "live" });
    // One provider all along: it joined once and again after the reconnect, and never left the room.
    expect(live.socket!.of("page:join")).toHaveLength(2);
    expect(live.socket!.of("page:leave")).toHaveLength(0);
    second.unmount();
    expect(live.socket!.of("page:leave")).toHaveLength(1);
  });

  it("T084 round 4: a provider released with nothing unsent is closed, and the editor that comes back joins anew", async () => {
    const first = renderHook(() => usePageLive(PAGE, true), { wrapper });
    await advance();
    act(() => joinOk(live.socket!, serverDoc()));
    await advance();
    const provider = first.result.current.provider!;
    first.unmount();
    expect(live.socket!.of("page:leave")).toHaveLength(1);
    const second = renderHook(() => usePageLive(PAGE, true), { wrapper });
    await advance();
    expect(second.result.current.mode).toBe("pending");
    expect(live.socket!.of("page:join")).toHaveLength(2);
    act(() => joinOk(live.socket!, serverDoc()));
    await advance();
    expect(second.result.current.mode).toBe("live");
    expect(second.result.current.provider).not.toBe(provider);
  });
});

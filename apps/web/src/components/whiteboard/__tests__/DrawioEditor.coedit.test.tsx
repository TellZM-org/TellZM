/**
 * Feature 068 — the editor passes on what draw.io, the other people and the
 * server say. jsdom cannot run the draw.io frame, so its messages are written
 * here by hand. What is stored when, and what happens to whose change, is
 * tested in lib/__tests__/drawio-sync.test.ts.
 */
import type { ReactElement } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, act, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DrawioEditor } from "../DrawioEditor";
import { ApiError } from "../../../lib/api-client";
import type { Whiteboard } from "@axon/shared-types";

const DRAWIO_ORIGIN = "https://drawio.tellzm.com";

vi.mock("../../../hooks/useDrawioOrigin", () => ({
  useDrawioOrigin: () => DRAWIO_ORIGIN,
}));

const h = vi.hoisted(() => {
  const state = {
    onRemote: null as ((patch: unknown) => void) | null,
    onReplaced: null as (() => void) | null,
    onScene: null as ((data: Record<string, unknown>) => void) | null,
  };
  return {
    state,
    sendPatch: vi.fn(),
    haveAllOf: vi.fn(),
    replaceMutate: vi.fn(),
    thumbMutate: vi.fn(),
    get: vi.fn(),
  };
});

vi.mock("../../../hooks/useDrawioCoedit", () => ({
  useDrawioCoedit: () => ({
    sendPatch: h.sendPatch,
    sentMark: () => ({ id: "me", seq: 7 }),
    onRemotePatch: (cb: typeof h.state.onRemote) => { h.state.onRemote = cb; },
    onReplaced: (cb: typeof h.state.onReplaced) => { h.state.onReplaced = cb; },
    haveAllOf: h.haveAllOf,
    patchAnswered: (ok: boolean) => !ok,
    markResynced: () => {},
    isDegraded: false,
  }),
}));
vi.mock("../../../lib/api-client", async (original) => ({ ...(await original<object>()), api: { get: h.get } }));
vi.mock("../../../hooks/useWhiteboardLock", () => ({
  useWhiteboardLock: () => ({
    holderUserId: null, holderName: null, isHolder: false,
    acquire: vi.fn(), release: vi.fn(), takeover: vi.fn(),
  }),
}));
vi.mock("../../../hooks/useWhiteboardRoom", () => ({
  useWhiteboardRoom: () => ({ others: {}, sendPresence: vi.fn() }),
}));
vi.mock("../../../hooks/useWhiteboards", () => ({
  useReplaceScene: () => ({ mutateAsync: h.replaceMutate }),
  useUpdateWhiteboardThumbnail: () => ({ mutateAsync: h.thumbMutate }),
}));
vi.mock("../../../stores/versions.store", () => ({ useVersionsStore: () => vi.fn() }));
vi.mock("../../../lib/socket", () => ({
  useSocketEvent: (_event: string, handler: typeof h.state.onScene) => { h.state.onScene = handler; },
}));
vi.mock("@edition/auth", () => ({
  useUser: () => ({
    isLoaded: true,
    isSignedIn: true,
    user: { id: "u1", firstName: "Adam", fullName: "Adam Ahmed", email: null, imageUrl: null },
  }),
}));

const whiteboard: Whiteboard = {
  sceneRevision: 0,
  id: "wb1",
  workspaceId: "ws1",
  kind: "diagram",
  title: "Test diagram",
  scene: {
    shapes: [], connections: [], groups: [],
    viewport: { x: 0, y: 0, zoom: 1 }, schemaVersion: 1, drawioXml: undefined,
  },
  thumbnailUrl: null, homePageId: null, homeBlockId: null,
  ownerId: "u1", callerAccess: "EDIT",
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
};

function renderWithClient(ui: ReactElement) {
  return render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
}

function spyIframe(container: HTMLElement) {
  const iframe = container.querySelector("iframe");
  if (!iframe) throw new Error("no iframe rendered");
  const post = vi.fn();
  Object.defineProperty(iframe, "contentWindow", { configurable: true, value: { postMessage: post } });
  return post;
}

/** A message from draw.io: from the frame on screen, as the real one comes from its own window. */
function fromDrawio(data: object, source: Window | null = document.querySelector("iframe")?.contentWindow ?? null) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(data), origin: DRAWIO_ORIGIN, source }));
  });
}

function findMessage(post: ReturnType<typeof vi.fn>, predicate: (m: Record<string, unknown>) => boolean) {
  for (const call of post.mock.calls) {
    try {
      const parsed = JSON.parse(call[0] as string) as Record<string, unknown>;
      if (predicate(parsed)) return parsed;
    } catch { /* ignore non-JSON */ }
  }
  return undefined;
}
const byAction = (a: string) => (m: Record<string, unknown>) => m["action"] === a;

const stored = (xml: string, revision: number) => ({ ...whiteboard, sceneRevision: revision, scene: { ...whiteboard.scene, drawioXml: xml } });

/** The editor on version 4 of a diagram, with draw.io ready. `sent` is what draw.io gets from now on. */
function open(options: { readOnly?: boolean } = {}) {
  const states: string[] = [];
  const view = renderWithClient(<DrawioEditor whiteboard={stored("OLD", 4)} onSaveStateChange={(s) => states.push(s)} {...options} />);
  const post = spyIframe(view.container);
  fromDrawio({ event: "init" });
  const load = findMessage(post, byAction("load"));
  fromDrawio({ event: "load" });
  post.mockClear();
  return { ...view, states, load, sent: () => post.mock.calls.map(([message]) => JSON.parse(message as string) as Record<string, unknown>) };
}
const change = () => fromDrawio({ event: "autosave", patch: "mine", checksum: "9" });
const exported = (xml: string) => act(async () => { fromDrawio({ event: "export", format: "xml", xml }); });
const saves = () => h.replaceMutate.mock.calls.map(([input]) => input as { scene: { drawioXml?: string }; ifRevision: number; editor: unknown });

describe("DrawioEditor with several people", () => {
  beforeEach(() => {
    for (const mock of [h.sendPatch, h.haveAllOf, h.replaceMutate, h.thumbMutate, h.get]) mock.mockReset();
    h.replaceMutate.mockResolvedValue({ revision: 5 });
    vi.stubEnv("NEXT_PUBLIC_REALTIME_ENABLED", "true");
  });
  afterEach(() => {
    cleanup();
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    vi.unstubAllEnvs();
  });

  it("opens the diagram so that draw.io reports each change as a patch", () => {
    expect(open().load).toMatchObject({ xml: "OLD", editable: true, autosave: 1, diffSync: { patchOnly: true } });
  });

  it("sends a change to the others and stores the diagram, on top of the version it is based on", async () => {
    const { sent, states } = open();
    change();
    expect(h.sendPatch).toHaveBeenCalledWith({ patch: "mine", checksum: "9" });
    expect(sent()).toEqual([{ action: "export", format: "xml" }]);
    await exported("NEW");
    expect(saves()).toEqual([{ scene: expect.objectContaining({ drawioXml: "NEW" }), ifRevision: 4, editor: { id: "me", seq: 7 } }]);
    expect(states.at(-1)).toBe("saved");
  });

  it("closes an open label when the person presses something outside the canvas or goes back", async () => {
    const { sent, container } = open();
    const frame = container.querySelector("iframe") as HTMLIFrameElement;
    act(() => { window.dispatchEvent(new Event("pointerdown")); });
    expect(sent()).toEqual([]); // they were not in the canvas
    frame.focus();
    act(() => { window.dispatchEvent(new Event("pointerdown")); });
    act(() => { window.dispatchEvent(new PopStateEvent("popstate")); });
    expect(sent()).toEqual([{ action: "snapshot" }, { action: "snapshot" }]);
    // The held Back is done again before this test ends. Later, it would reach the editor of another test,
    // which would then close as after a Back and store its diagram half a second late.
    const again = vi.fn();
    window.addEventListener("popstate", again);
    try {
      await exported("OLD");
      await waitFor(() => expect(again).toHaveBeenCalledTimes(1));
    } finally {
      window.removeEventListener("popstate", again);
    }
  });


  it("holds the browser's Back while the canvas has the focus, until the open label is stored, then lets the page go", async () => {
    const { sent, container } = open();
    const next = vi.fn(); // stands in for Next's own listener, registered without capture
    window.addEventListener("popstate", next);
    try {
      (container.querySelector("iframe") as HTMLIFrameElement).focus();
      act(() => { window.dispatchEvent(new PopStateEvent("popstate", { state: { tree: "previous" } })); });
      expect(next).not.toHaveBeenCalled();
      await waitFor(() => expect(sent()).toContainEqual({ action: "export", format: "xml" }));
      expect(sent()[0]).toEqual({ action: "snapshot" });
      change(); // closing the label by `snapshot` makes draw.io report the change
      await exported("WITH LABEL");
      await waitFor(() => expect(next).toHaveBeenCalledTimes(1));
      expect((next.mock.calls[0]![0] as PopStateEvent).state).toEqual({ tree: "previous" });
      expect(saves().at(-1)?.scene.drawioXml).toBe("WITH LABEL");
    } finally {
      window.removeEventListener("popstate", next);
    }
  });

  it("holds the Back at the Navigation API's navigate, which comes before the page under it is drawn", async () => {
    const traverseTo = vi.fn(() => ({ finished: Promise.resolve() }));
    const nav = Object.assign(new EventTarget(), { traverseTo });
    (window as unknown as { navigation?: unknown }).navigation = nav;
    const back = () => {
      const e = Object.assign(new Event("navigate", { cancelable: true }), { navigationType: "traverse", destination: { key: "k-list" } });
      act(() => { nav.dispatchEvent(e); });
      return e;
    };
    try {
      const { sent, container } = open();
      (container.querySelector("iframe") as HTMLIFrameElement).focus();
      const first = back();
      expect(first.defaultPrevented).toBe(true);
      await waitFor(() => expect(sent()).toContainEqual({ action: "export", format: "xml" }));
      expect(traverseTo).not.toHaveBeenCalled();
      change();
      await exported("WITH LABEL");
      await waitFor(() => expect(traverseTo).toHaveBeenCalledWith("k-list"));
      expect(saves().at(-1)?.scene.drawioXml).toBe("WITH LABEL");
      expect(back().defaultPrevented).toBe(false); // the Back done again goes through
      // popstate is not held a second time where the Navigation API holds
      const next = vi.fn();
      window.addEventListener("popstate", next);
      act(() => { window.dispatchEvent(new PopStateEvent("popstate", { state: {} })); });
      expect(next).toHaveBeenCalledTimes(1);
      window.removeEventListener("popstate", next);
    } finally {
      delete (window as unknown as { navigation?: unknown }).navigation;
    }
  });

  it("does not hold the Back when the canvas does not have the focus", () => {
    open();
    const next = vi.fn();
    window.addEventListener("popstate", next);
    try {
      act(() => { window.dispatchEvent(new PopStateEvent("popstate")); });
      expect(next).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("popstate", next);
    }
  });

  it("stores the picture that comes with it when one is due, and no second one", async () => {
    const { container } = open();
    h.thumbMutate.mockResolvedValue(undefined);
    const picture = (shape: string) => `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg"><${shape}/></svg>`)}`;
    const save = async (xml: string) => { change(); await exported(xml); };
    const answer = (data: object) => act(async () => { fromDrawio({ event: "export", ...data }); });
    await save("ONE");
    await answer({ format: "svg", data: picture("rect") });
    expect(h.thumbMutate).toHaveBeenCalledTimes(1);
    await save("TWO"); // within ten seconds: the picture waits
    (container.querySelector("iframe") as HTMLIFrameElement).focus();
    await answer({ exit: false, data: picture("circle") });
    expect(h.thumbMutate).toHaveBeenCalledTimes(2);
    expect(h.thumbMutate.mock.calls[1]?.[0]).toContain("<circle/>");
    await answer({ exit: false, data: picture("circle") });
    expect(h.thumbMutate).toHaveBeenCalledTimes(2);
  });

  it("puts a change of someone else on the canvas, and asks again for a diagram that may lack it", async () => {
    const { sent } = open();
    change();
    act(() => h.state.onRemote?.("theirs"));
    expect(sent().at(-1)).toEqual({ action: "patch", patch: "theirs" });
    await exported("WITHOUT THEIRS");
    expect(saves()).toEqual([]);
    fromDrawio({ event: "patch", checksum: "1" });
    await exported("WITH THEIRS");
    expect(saves()[0]?.scene.drawioXml).toBe("WITH THEIRS");
  });

  it("builds on someone else's save when all of it is here, and fetches the diagram when it is not", async () => {
    const { sent } = open();
    h.haveAllOf.mockReturnValueOnce(true);
    act(() => h.state.onScene?.({ whiteboardId: "wb1", revision: 5, editor: { id: "ben", seq: 2 } }));
    expect(h.haveAllOf).toHaveBeenCalledWith({ id: "ben", seq: 2 });
    expect(h.get).not.toHaveBeenCalled();
    change();
    await exported("NEW");
    expect(saves()[0]?.ifRevision).toBe(5);

    h.haveAllOf.mockReturnValueOnce(false);
    h.get.mockResolvedValue(stored("THEIRS", 9));
    await act(async () => h.state.onScene?.({ whiteboardId: "wb1", revision: 9, editor: { id: "ben", seq: 4 } }));
    expect(sent().at(-1)).toEqual({ action: "merge", xml: "THEIRS" });
  });

  it("keeps the change when the save is refused: merges, puts it back and saves again", async () => {
    const { sent } = open();
    h.replaceMutate.mockRejectedValueOnce(new ApiError("STALE_SCENE", "changed", 409));
    h.get.mockResolvedValue(stored("THEIRS", 6));
    change();
    await exported("MINE");
    expect(sent().at(-1)).toEqual({ action: "merge", xml: "THEIRS" });
    await act(async () => fromDrawio({ event: "merge" }));
    expect(sent().at(-1)).toEqual({ action: "patch", patch: "mine" });
    await act(async () => fromDrawio({ event: "patch", checksum: "1" }));
    await exported("BOTH");
    expect(saves().map((save) => [save.scene.drawioXml, save.ifRevision])).toEqual([["MINE", 4], ["BOTH", 6]]);
  });

  it("shows a diagram that an assistant wrote anew", async () => {
    const { sent } = open();
    h.get.mockResolvedValue(stored("ANEW", 5));
    await act(async () => h.state.onReplaced?.());
    expect(sent()).toEqual([expect.objectContaining({ action: "load", xml: "ANEW", diffSync: { patchOnly: true } })]);
  });

  it("fetches the diagram when draw.io could not put a change on the canvas", async () => {
    open();
    h.get.mockResolvedValue(stored("THEIRS", 5));
    act(() => h.state.onRemote?.("theirs"));
    await act(async () => fromDrawio({ event: "patch", error: "no" }));
    expect(h.get).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["leaving the page", ({ unmount }: ReturnType<typeof open>) => unmount()],
    ["closing the tab", () => window.dispatchEvent(new Event("pagehide"))],
  ])("%s stores the last change", async (_how, leave) => {
    const view = open();
    change();
    await exported("FIRST");
    change();
    await exported("SECOND");
    expect(saves()).toHaveLength(1);
    act(() => leave(view));
    // Sent at once, or as soon as the first save has settled: never left behind.
    await waitFor(() => expect(saves().at(-1)?.scene.drawioXml).toBe("SECOND"));
  });

  it("takes messages only from its own frame: another diagram's frame, of the same origin, is ignored", async () => {
    open();
    const other = document.createElement("iframe");
    document.body.appendChild(other);
    try {
      fromDrawio({ event: "autosave", patch: "theirs", checksum: "9" }, other.contentWindow);
      expect(h.sendPatch).not.toHaveBeenCalled();
      change();
      expect(h.sendPatch).toHaveBeenCalledWith({ patch: "mine", checksum: "9" });
    } finally {
      other.remove();
    }
  });

  it("switching to another tab stores it as well, and nothing when there is no change", async () => {
    const { sent } = open();
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(sent()).toEqual([]);
    change();
    await exported("FIRST");
    change();
    const before = sent().length;
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
    expect(sent().slice(before)).toEqual([{ action: "export", format: "xml" }]);
  });

  it("who may only view sees the others draw and never writes", async () => {
    const { load, sent, unmount } = open({ readOnly: true });
    expect(load).toMatchObject({ editable: false, autosave: 0, diffSync: { patchOnly: true } });
    act(() => h.state.onRemote?.("theirs"));
    expect(sent()).toEqual([{ action: "patch", patch: "theirs" }]);
    change();
    act(() => unmount());
    expect(h.sendPatch).not.toHaveBeenCalled();
    expect(saves()).toEqual([]);
  });

  it("a picture for the library is not mixed up with the diagram", async () => {
    vi.useFakeTimers();
    open();
    await act(() => vi.advanceTimersByTimeAsync(2500)); // the picture is asked for
    fromDrawio({ event: "export", format: "xml", xml: "OLD" });
    await act(async () => fromDrawio({ event: "export", format: "svg", data: "<svg/>", xml: "OLD" }));
    expect(h.thumbMutate).toHaveBeenCalledWith("<svg/>");
    expect(saves()).toEqual([]);
    vi.useRealTimers();
  });
});

describe("DrawioEditor without the live layer", () => {
  beforeEach(() => {
    for (const mock of [h.sendPatch, h.replaceMutate, h.get]) mock.mockReset();
    h.replaceMutate.mockResolvedValue({ revision: 5 });
    vi.stubEnv("NEXT_PUBLIC_REALTIME_ENABLED", "");
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
  });

  it("stores every change as draw.io gives it, and sends nothing to others", async () => {
    const { load } = open();
    expect(load?.["diffSync"]).toBeUndefined();
    await act(async () => fromDrawio({ event: "autosave", xml: "NEW" }));
    expect(saves().map((save) => [save.scene.drawioXml, save.ifRevision])).toEqual([["NEW", 4]]);
    expect(h.sendPatch).not.toHaveBeenCalled();
    expect(h.state.onRemote).toBeNull();
  });
});

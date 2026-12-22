/**
 * Feature 066 Phase 2, Task 3 — Excalidraw applies remote scene changes live.
 *
 * Mirrors the mocking conventions in `WhiteboardEditor.presence.test.tsx`:
 *   - `next/dynamic` — trivial wrapper that runs the real loader.
 *   - `@excalidraw/excalidraw` — stub `Excalidraw` that calls `props.excalidrawAPI(...)`
 *     on mount with `updateScene` + `getAppState` spies.
 *   - `useWhiteboardRoom` — no-op (isolates presence wiring, not under test here).
 *   - `../../lib/socket`'s `useSocketEvent` — captures the handler registered for
 *     `whiteboard:scene_changed` so the test can fire it directly with a synthetic
 *     `SceneDelta` payload, without a real socket.io connection.
 *
 * Fix round 1 (Critical, confirmed against @excalidraw/excalidraw@0.18.1 runtime
 * behavior): `updateScene` re-enters `onChange` synchronously (updateScene →
 * replaceAllElements → scene.onUpdate → triggerRender → setState →
 * componentDidUpdate → props.onChange). The initial version of this test used a
 * `updateScene` stub that was a bare spy — it could never have caught a bug where
 * our own `updateScene({ elements })` call re-triggers `handleChange` and
 * schedules a redundant autosave PUT for an inbound-only change. The mock
 * `Excalidraw` below fixes that: its `updateScene` stub actually invokes the
 * `onChange` prop it was given, faithfully simulating the re-entrant call.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import * as React from "react";
import { ApiError } from "../../../lib/api-client";
import { WhiteboardEditor } from "../WhiteboardEditor";
import type { Whiteboard, Shape } from "@axon/shared-types";

const { updateSceneMock, getAppStateMock, socketEventHandlers, replaceMutateAsyncMock, onChangeRef, lastPushedElementsJsonRef } =
  vi.hoisted(() => {
    const onChangeRef: {
      current: ((elements: unknown[], appState: unknown, files: unknown) => void) | null;
    } = { current: null };
    // Tracks the elements array we last "rendered", so updateSceneMock can
    // decide whether a given call is a genuine change (see below).
    const lastPushedElementsJsonRef = { current: JSON.stringify([]) };
    // Faithful to the real @excalidraw/excalidraw@0.18.1 runtime: updateScene
    // re-enters onChange synchronously (updateScene → replaceAllElements →
    // scene.onUpdate → triggerRender → setState → componentDidUpdate →
    // props.onChange) — BUT only when it actually changes what's rendered.
    // A `data.elements` payload identical to what's already on screen is a
    // no-op Excalidraw wouldn't re-render for, so it wouldn't fire onChange
    // either (fix round 2, Important — see WhiteboardEditor.tsx's note on
    // contentRef). Simulating that suppression here is what lets this
    // file's leak-reproduction test actually distinguish a correct
    // implementation (never calls updateScene for a no-op delta) from a
    // naive one (calls it anyway, but since the elements are unchanged, no
    // onChange fires to consume the flag it armed).
    const updateSceneMock = vi.fn((data: { elements?: unknown[]; collaborators?: unknown }) => {
      if (data.elements) {
        const json = JSON.stringify(data.elements);
        if (json === lastPushedElementsJsonRef.current) return; // no-op: no re-entrant onChange
        lastPushedElementsJsonRef.current = json;
      }
      onChangeRef.current?.(data.elements ?? [], {}, {});
    });
    return {
      updateSceneMock,
      getAppStateMock: vi.fn(() => ({ selectedElementIds: {} })),
      socketEventHandlers: new Map<string, (data: Record<string, unknown>) => void>(),
      replaceMutateAsyncMock: vi.fn(),
      onChangeRef,
      lastPushedElementsJsonRef,
    };
  });

vi.mock("next/dynamic", () => ({
  default: (loader: () => Promise<unknown>) => {
    function DynamicWrapper(props: Record<string, unknown>) {
      const [Comp, setComp] = React.useState<React.ComponentType<Record<string, unknown>> | null>(
        null,
      );
      React.useEffect(() => {
        let alive = true;
        loader().then((resolved) => {
          if (alive) setComp(() => resolved as React.ComponentType<Record<string, unknown>>);
        });
        return () => {
          alive = false;
        };
      }, []);
      if (!Comp) return null;
      return React.createElement(Comp, props);
    }
    return DynamicWrapper;
  },
}));

vi.mock("@excalidraw/excalidraw/index.css", () => ({}));

vi.mock("@excalidraw/excalidraw", () => ({
  convertToExcalidrawElements: () => [],
  restoreElements: (elements: unknown[]) => elements,
  Excalidraw: (props: {
    excalidrawAPI?: (api: unknown) => void;
    initialData?: () => { elements: unknown[] };
    onChange?: (elements: unknown[], appState: unknown, files: unknown) => void;
  }) => {
    // Keep the latest onChange available to updateSceneMock's re-entrant call
    // on every render — not just mount — same as the real Excalidraw's stable
    // internal reference to the latest onChange prop.
    onChangeRef.current = props.onChange ?? null;

    // Handed over while it is constructed, before it asks for the board, as the real one does.
    React.useState(() => props.excalidrawAPI?.({ updateScene: updateSceneMock, getAppState: getAppStateMock }));
    // In the commit that shows it, as the real one (componentDidUpdate): nobody can draw before the first report.
    React.useLayoutEffect(() => {
      // The real editor reports the board it has loaded once, before any edit.
      const loaded = props.initialData?.().elements ?? [];
      lastPushedElementsJsonRef.current = JSON.stringify(loaded);
      props.onChange?.(loaded, {}, {});
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return React.createElement("div", { "data-testid": "excalidraw-stub" });
  },
}));

vi.mock("../../../hooks/useWhiteboardRoom", () => ({
  useWhiteboardRoom: () => ({ others: {}, sendPresence: vi.fn() }),
}));

vi.mock("../../../hooks/useWhiteboards", () => ({
  useReplaceScene: () => ({ mutateAsync: replaceMutateAsyncMock }),
}));

vi.mock("../../../stores/versions.store", () => ({
  useVersionsStore: () => vi.fn(),
}));

vi.mock("../../../lib/socket", () => ({
  useSocketEvent: (event: string, handler: (data: Record<string, unknown>) => void) => {
    socketEventHandlers.set(event, handler);
  },
}));

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: fetchMock } };
});

const saves = async (input: { ifRevision: number }) => ({ revision: input.ifRevision + 1 });

const whiteboard: Whiteboard = {
  sceneRevision: 0,
  id: "wb1",
  workspaceId: "ws1",
  kind: "whiteboard",
  title: "Test board",
  scene: {
    shapes: [],
    connections: [],
    groups: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    schemaVersion: 1,
  },
  thumbnailUrl: null,
  homePageId: null,
  homeBlockId: null,
  ownerId: "u1",
  callerAccess: "EDIT",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const addedShape: Shape = {
  id: "shp_new",
  type: "rectangle",
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  rotation: 0,
  zIndex: 0,
  locked: false,
  groupIds: [],
  content: "",
  style: { fill: "#fff", stroke: "#000", strokeWidth: 2, strokeStyle: "solid", opacity: 1 },
} as Shape;

const AUTOSAVE_DEBOUNCE_MS = 1500;

describe("WhiteboardEditor — live-apply remote scene changes", () => {
  beforeEach(() => {
    updateSceneMock.mockClear();
    getAppStateMock.mockClear();
    // Reset to the default baseline (nothing selected) — some tests below
    // override this with mockReturnValue, which (unlike mockClear) persists
    // across tests unless reset explicitly.
    getAppStateMock.mockReturnValue({ selectedElementIds: {} });
    replaceMutateAsyncMock.mockReset();
    replaceMutateAsyncMock.mockImplementation(saves);
    socketEventHandlers.clear();
    onChangeRef.current = null;
    lastPushedElementsJsonRef.current = JSON.stringify([]);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("applies a whiteboard:scene_changed delta for this board via updateScene", async () => {
    render(<WhiteboardEditor whiteboard={whiteboard} />);
    await screen.findByTestId("excalidraw-stub");

    updateSceneMock.mockClear();

    const handler = socketEventHandlers.get("whiteboard:scene_changed");
    expect(handler).toBeDefined();

    act(() => {
      handler?.({
        whiteboardId: "wb1",
        actorId: "other-user",
        delta: { kind: "shape_added", shape: addedShape },
      });
    });

    expect(updateSceneMock).toHaveBeenCalled();
    const lastCall = updateSceneMock.mock.calls[updateSceneMock.mock.calls.length - 1]?.[0] as {
      elements: Array<{ id: string }>;
    };
    expect(lastCall.elements.some((e) => e.id === "shp_new")).toBe(true);
  });

  it("ignores a whiteboard:scene_changed event for a different whiteboardId", async () => {
    render(<WhiteboardEditor whiteboard={whiteboard} />);
    await screen.findByTestId("excalidraw-stub");

    updateSceneMock.mockClear();

    const handler = socketEventHandlers.get("whiteboard:scene_changed");
    expect(handler).toBeDefined();

    act(() => {
      handler?.({
        whiteboardId: "other-board",
        actorId: "other-user",
        delta: { kind: "shape_added", shape: addedShape },
      });
    });

    expect(updateSceneMock).not.toHaveBeenCalled();
  });

  it("does NOT persist or mark unsaved for an inbound scene_changed apply, even though updateScene re-enters onChange", async () => {
    const onSaveStateChange = vi.fn();
    render(<WhiteboardEditor whiteboard={whiteboard} onSaveStateChange={onSaveStateChange} />);
    await screen.findByTestId("excalidraw-stub");

    // Sanity check: the mock Excalidraw really does simulate the re-entrant
    // onChange call the real library makes from inside updateScene. Without
    // this, the test below would pass vacuously (no re-entry => nothing to
    // guard against).
    expect(onChangeRef.current).not.toBeNull();

    onSaveStateChange.mockClear();
    updateSceneMock.mockClear();

    vi.useFakeTimers();

    const handler = socketEventHandlers.get("whiteboard:scene_changed");
    expect(handler).toBeDefined();

    act(() => {
      handler?.({
        whiteboardId: "wb1",
        actorId: "other-user",
        delta: { kind: "shape_added", shape: addedShape },
      });
    });

    // Confirm the re-entrant onChange really fired as a result of updateScene
    // (this is what a naive implementation would misread as a local edit).
    expect(updateSceneMock).toHaveBeenCalled();

    // Advance well past the 1500ms autosave debounce — if the inbound apply
    // were (incorrectly) treated as a local edit, a persist() call would be
    // scheduled and would have fired by now.
    act(() => {
      vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS + 500);
    });

    expect(replaceMutateAsyncMock).not.toHaveBeenCalled();
    expect(onSaveStateChange).not.toHaveBeenCalledWith("unsaved");
  });

  it("does not touch the canvas for a no-op scene_changed delta — the user's next real edit still autosaves", async () => {
    const onSaveStateChange = vi.fn();
    render(<WhiteboardEditor whiteboard={whiteboard} onSaveStateChange={onSaveStateChange} />);
    await screen.findByTestId("excalidraw-stub");

    const handler = socketEventHandlers.get("whiteboard:scene_changed");
    expect(handler).toBeDefined();
    const change = { whiteboardId: "wb1", actorId: "other-user", delta: { kind: "shape_added", shape: addedShape } };
    act(() => handler?.(change));

    onSaveStateChange.mockClear();
    updateSceneMock.mockClear();
    replaceMutateAsyncMock.mockClear();

    vi.useFakeTimers();

    // The same change once more: the board already has it.
    act(() => handler?.(change));

    expect(updateSceneMock).not.toHaveBeenCalled();

    // Now the local user makes a genuine edit — Excalidraw calls onChange
    // directly (not via our updateScene, so not via updateSceneMock).
    act(() => {
      onChangeRef.current?.(
        [{ id: "shp_local_edit", type: "rectangle", x: 0, y: 0, width: 10, height: 10 }],
        {},
        {},
      );
    });

    act(() => {
      vi.advanceTimersByTime(AUTOSAVE_DEBOUNCE_MS + 500);
    });

    expect(replaceMutateAsyncMock).toHaveBeenCalledTimes(1);
    expect(onSaveStateChange).toHaveBeenCalledWith("unsaved");
  });
});

describe("WhiteboardEditor — when it saves", () => {
  const box = { id: "b", type: "rectangle", x: 0, y: 0, width: 10, height: 10 };
  const open = async () => {
    const view = render(<WhiteboardEditor whiteboard={whiteboard} />);
    await screen.findByTestId("excalidraw-stub");
    vi.useFakeTimers();
    return view;
  };
  const report = (elements: unknown[]) => act(() => onChangeRef.current?.(elements, {}, {}));
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  beforeEach(() => {
    replaceMutateAsyncMock.mockReset();
    replaceMutateAsyncMock.mockImplementation(saves);
    fetchMock.mockReset();
    onChangeRef.current = null;
    lastPushedElementsJsonRef.current = JSON.stringify([]);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("not on opening, nor when the editor reports the same board again", async () => {
    await open();
    report([]);
    report([]);
    await wait(60_000);
    expect(replaceMutateAsyncMock).not.toHaveBeenCalled();
  });

  it("once for an edit, however often it is reported afterwards", async () => {
    await open();
    report([box]);
    await wait(AUTOSAVE_DEBOUNCE_MS);
    report([box]);
    await wait(60_000);
    expect(replaceMutateAsyncMock).toHaveBeenCalledTimes(1);
  });

  it("again some seconds after a save that failed", async () => {
    replaceMutateAsyncMock.mockRejectedValueOnce(new Error("offline"));
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    await open();
    report([box]);
    await wait(AUTOSAVE_DEBOUNCE_MS);
    expect(replaceMutateAsyncMock).toHaveBeenCalledTimes(1);
    await wait(60_000);
    expect(replaceMutateAsyncMock).toHaveBeenCalledTimes(2);
  });

  it("not again when the API has refused the board", async () => {
    replaceMutateAsyncMock.mockRejectedValue(new ApiError("SCENE_TOO_LARGE", "too large", 400));
    vi.spyOn(console, "error").mockImplementationOnce(() => undefined);
    await open();
    report([box]);
    await wait(60_000);
    expect(replaceMutateAsyncMock).toHaveBeenCalledTimes(1);
  });

  it("with a change someone else made while the edit was waiting", async () => {
    await open();
    report([box]);
    await wait(500);
    act(() => socketEventHandlers.get("whiteboard:scene_changed")?.({ whiteboardId: "wb1", delta: { kind: "shape_added", shape: addedShape } }));
    await wait(60_000);
    expect(replaceMutateAsyncMock).toHaveBeenCalledTimes(1);
    expect(replaceMutateAsyncMock.mock.calls[0]![0].scene.shapes).toMatchObject([{ id: "shp_new" }, { id: "b" }]);
  });

  it.each([
    ["drawn", { newElement: { id: "b" } }],
    ["moved", { selectedElementsAreBeingDragged: true }],
    ["resized", { isResizing: true }],
  ])("leaves the canvas alone while a shape is being %s, and shows the colleague's change afterwards", async (_word, inHand) => {
    await open();
    updateSceneMock.mockClear();
    getAppStateMock.mockReturnValue({ selectedElementIds: {}, ...inHand });
    report([{ ...box, width: 4 }]);
    act(() => socketEventHandlers.get("whiteboard:scene_changed")?.({ whiteboardId: "wb1", delta: { kind: "shape_added", shape: addedShape } }));
    report([{ ...box, width: 8 }]);
    expect(updateSceneMock).not.toHaveBeenCalled();

    getAppStateMock.mockReturnValue({ selectedElementIds: {} });
    report([box]);
    await wait(0);
    expect(updateSceneMock).toHaveBeenCalledTimes(1);
    expect((updateSceneMock.mock.calls[0] as unknown as [{ elements: unknown[] }])[0].elements).toMatchObject([{ id: "shp_new" }, { id: "b", width: 10 }]);
    await wait(60_000);
    expect(replaceMutateAsyncMock.mock.calls.at(-1)![0].scene.shapes).toMatchObject([{ id: "shp_new" }, { id: "b", width: 10 }]);
  });

  it("with a change someone else made while the canvas was still loading", async () => {
    render(<WhiteboardEditor whiteboard={whiteboard} />);
    expect(screen.queryByTestId("excalidraw-stub")).toBeNull();
    act(() => socketEventHandlers.get("whiteboard:scene_changed")?.({ whiteboardId: "wb1", delta: { kind: "shape_added", shape: addedShape } }));
    await screen.findByTestId("excalidraw-stub");
    vi.useFakeTimers();
    const onCanvas = JSON.parse(lastPushedElementsJsonRef.current) as unknown[];
    report([...onCanvas, box]);
    await wait(AUTOSAVE_DEBOUNCE_MS);
    expect(replaceMutateAsyncMock).toHaveBeenCalledTimes(1);
    expect(replaceMutateAsyncMock.mock.calls[0]![0].scene.shapes.map((s: Shape) => s.id).sort()).toEqual(["b", "shp_new"]);
  });

  it.each([
    ["the board is left", (view: Awaited<ReturnType<typeof open>>) => view.unmount()],
    ["the tab is closed", () => void window.dispatchEvent(new Event("pagehide"))],
  ])("at once when %s before the delay has passed, and not when nothing is waiting", async (_how, leave) => {
    const view = await open();
    report([box]);
    leave(view);
    expect(replaceMutateAsyncMock).toHaveBeenCalledTimes(1);
    expect(replaceMutateAsyncMock.mock.calls[0]![0].scene.shapes).toMatchObject([{ id: "b" }]);
    replaceMutateAsyncMock.mockClear();
    vi.useRealTimers();
    (await open()).unmount();
    expect(replaceMutateAsyncMock).not.toHaveBeenCalled();
  });

  // ── other people's work ──
  const shape = (id: string, more: Partial<Shape> = {}) => ({ ...addedShape, id, ...more }) as Shape;
  const onServer = (revision: number, shapes: Shape[]) => ({ ...whiteboard, sceneRevision: revision, scene: { ...whiteboard.scene, shapes } });
  const remote = (event: Record<string, unknown>) => act(() => socketEventHandlers.get("whiteboard:scene_changed")?.({ whiteboardId: "wb1", ...event }));
  const sent = (call: number) => replaceMutateAsyncMock.mock.calls[call]![0] as { scene: Whiteboard["scene"]; ifRevision: number };
  const ids = (call: number) => sent(call).scene.shapes.map((s) => s.id);
  const onCanvas = () => JSON.parse(lastPushedElementsJsonRef.current) as unknown[];
  const quiet = () => vi.spyOn(console, "error").mockImplementation(() => undefined);
  const stale = () => new ApiError("STALE_SCENE", "stale", 409);
  const openWith = async (shapes: Shape[]) => {
    render(<WhiteboardEditor whiteboard={onServer(0, shapes)} />);
    await screen.findByTestId("excalidraw-stub");
    vi.useFakeTimers();
  };

  it("says which state of the board it is based on, and the next one after its own save", async () => {
    await open();
    report([box]);
    await wait(AUTOSAVE_DEBOUNCE_MS);
    report([box, { ...box, id: "c" }]);
    await wait(AUTOSAVE_DEBOUNCE_MS);
    expect([sent(0).ifRevision, sent(1).ifRevision]).toEqual([0, 1]);
  });

  it("keeps what a colleague drew while this tab did not hear of it", async () => {
    quiet();
    fetchMock.mockResolvedValue(onServer(2, [shape("peer")]));
    replaceMutateAsyncMock.mockRejectedValueOnce(stale());
    await open();
    report([box]);
    await wait(AUTOSAVE_DEBOUNCE_MS);
    expect(replaceMutateAsyncMock).toHaveBeenCalledTimes(2);
    expect(sent(1).ifRevision).toBe(2);
    expect(ids(1)).toEqual(["peer", "b"]);
  });

  it("keeps a colleague's change to a shape this person has not touched", async () => {
    quiet();
    fetchMock.mockResolvedValue(onServer(2, [shape("old", { x: 500 })]));
    replaceMutateAsyncMock.mockRejectedValueOnce(stale());
    await openWith([shape("old")]);
    report([...onCanvas(), box]);
    await wait(AUTOSAVE_DEBOUNCE_MS);
    expect(sent(1).scene.shapes).toMatchObject([{ id: "old", x: 500 }, { id: "b" }]);
  });

  it("also when the board is left before the answer", async () => {
    quiet();
    fetchMock.mockResolvedValue(onServer(2, [shape("peer")]));
    replaceMutateAsyncMock.mockRejectedValueOnce(stale());
    const view = await open();
    report([box]);
    view.unmount();
    await wait(10);
    expect(ids(1)).toEqual(["peer", "b"]);
  });

  it("tries later when others keep saving, and then succeeds", async () => {
    quiet();
    let revision = 1;
    fetchMock.mockImplementation(async () => onServer(++revision, [shape("peer")]));
    for (let i = 0; i < 5; i++) replaceMutateAsyncMock.mockRejectedValueOnce(stale());
    await open();
    report([box]);
    await wait(AUTOSAVE_DEBOUNCE_MS);
    expect(replaceMutateAsyncMock).toHaveBeenCalledTimes(5);
    await wait(10_000);
    expect(ids(5)).toEqual(["peer", "b"]);
    await wait(60_000);
    expect(replaceMutateAsyncMock).toHaveBeenCalledTimes(6);
  });

  it("an unsaved shape stays when a colleague's whole board arrives", async () => {
    await open();
    report([box]);
    remote({ revision: 1, delta: { kind: "scene_replaced", scene: { ...whiteboard.scene, shapes: [shape("peer")] } } });
    await wait(AUTOSAVE_DEBOUNCE_MS);
    expect(sent(0).ifRevision).toBe(1);
    expect(ids(0)).toEqual(["peer", "b"]);
  });

  it("a shape deleted here stays deleted when a colleague's whole board arrives", async () => {
    await openWith([shape("old")]);
    report([]);
    remote({ revision: 1, delta: { kind: "scene_replaced", scene: { ...whiteboard.scene, shapes: [shape("old"), shape("peer")] } } });
    await wait(AUTOSAVE_DEBOUNCE_MS);
    expect(ids(0)).toEqual(["peer"]);
  });

  it("fetches the board when a change was missed, and after a reconnect", async () => {
    fetchMock.mockResolvedValue(onServer(3, [shape("missed"), shape("peer")]));
    await open();
    remote({ revision: 3, delta: { kind: "shape_added", shape: shape("peer") } });
    await wait(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    report([...onCanvas(), box]);
    await wait(AUTOSAVE_DEBOUNCE_MS);
    expect(sent(0).ifRevision).toBe(3);
    expect(ids(0)).toEqual(["missed", "peer", "b"]);
    act(() => socketEventHandlers.get("connect")?.({}));
    await wait(0);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("one at a time: an edit during a save follows with the new state", async () => {
    let answer: (value: { revision: number }) => void = () => undefined;
    replaceMutateAsyncMock.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await open();
    report([box]);
    await wait(AUTOSAVE_DEBOUNCE_MS);
    report([box, { ...box, id: "c" }]);
    await wait(AUTOSAVE_DEBOUNCE_MS);
    expect(replaceMutateAsyncMock).toHaveBeenCalledTimes(1);
    answer({ revision: 1 });
    await wait(10);
    expect(sent(1).ifRevision).toBe(1);
    expect(ids(1)).toEqual(["b", "c"]);
  });
});

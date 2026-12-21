/**
 * Feature 066 Phase 1, Task 6 — Excalidraw live collaborator cursors.
 *
 * `WhiteboardEditor` loads `@excalidraw/excalidraw` via `next/dynamic` (client-only,
 * heavy bundle). To unit-test the presence wiring without a real Excalidraw canvas,
 * this file mocks three things:
 *   - `next/dynamic` — replaced with a trivial wrapper that runs the real loader
 *     function and renders whatever it resolves to, so the dynamic-import
 *     mechanics don't need jsdom/webpack support.
 *   - `@excalidraw/excalidraw` (+ its `index.css` side-effect import) — replaced
 *     with a stub `Excalidraw` component that (a) calls `props.excalidrawAPI(...)`
 *     on mount with a fake imperative API (`updateScene` + `getAppState` spies),
 *     and (b) exposes a test-only button that invokes `props.onPointerUpdate(...)`
 *     so we can assert the outbound presence wiring without simulating real
 *     pointer events on a canvas that doesn't exist in this test.
 *   - `useWhiteboardRoom` (Task 4) — replaced with a controllable `others` map and
 *     a `sendPresence` spy, so the inbound collaborators effect can be exercised
 *     by mutating `roomState.others` and forcing a re-render.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import * as React from "react";
import { WhiteboardEditor } from "../WhiteboardEditor";
import type { Whiteboard } from "@axon/shared-types";
import type { PresenceUser } from "../../../lib/whiteboard-presence";

const { updateSceneMock, getAppStateMock, sendPresenceMock, useWhiteboardRoomMock, roomState } =
  vi.hoisted(() => {
    const roomState: { others: Record<string, unknown> } = { others: {} };
    return {
      updateSceneMock: vi.fn(),
      getAppStateMock: vi.fn(() => ({ selectedElementIds: {} })),
      sendPresenceMock: vi.fn(),
      useWhiteboardRoomMock: vi.fn(),
      roomState,
    };
  });

// next/dynamic: run the real loader (which imports the mocked @excalidraw/excalidraw
// below) and render whatever it resolves to once the promise settles.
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
    onPointerUpdate?: (p: { pointer: { x: number; y: number; tool: "pointer" | "laser" } }) => void;
  }) => {
    React.useEffect(() => {
      props.excalidrawAPI?.({
        updateScene: updateSceneMock,
        getAppState: getAppStateMock,
      });
      // Mount-only: excalidrawAPI is a stable ref-setter callback in the real
      // component too, so re-running this on every prop change isn't needed.
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return React.createElement("button", {
      type: "button",
      "data-testid": "trigger-pointer-update",
      onClick: () => props.onPointerUpdate?.({ pointer: { x: 5, y: 6, tool: "pointer" } }),
    });
  },
}));

vi.mock("../../../hooks/useWhiteboardRoom", () => ({
  useWhiteboardRoom: useWhiteboardRoomMock,
}));

vi.mock("../../../hooks/useWhiteboards", () => ({
  useReplaceScene: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock("../../../stores/versions.store", () => ({
  useVersionsStore: () => vi.fn(),
}));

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

describe("WhiteboardEditor — live collaborator cursors", () => {
  beforeEach(() => {
    updateSceneMock.mockClear();
    getAppStateMock.mockClear();
    sendPresenceMock.mockClear();
    roomState.others = {};
    useWhiteboardRoomMock.mockImplementation(() => ({
      others: roomState.others,
      sendPresence: sendPresenceMock,
    }));
  });

  afterEach(() => {
    cleanup();
  });

  it("forwards onPointerUpdate to sendPresence with scene coordinates", async () => {
    render(<WhiteboardEditor whiteboard={whiteboard} />);

    const trigger = await screen.findByTestId("trigger-pointer-update");
    fireEvent.click(trigger);

    expect(sendPresenceMock).toHaveBeenCalledWith(
      expect.objectContaining({ x: 5, y: 6, selectedIds: [] }),
    );
  });

  it("applies the others map to Excalidraw via updateScene({ collaborators })", async () => {
    const { rerender } = render(<WhiteboardEditor whiteboard={whiteboard} />);
    await screen.findByTestId("trigger-pointer-update");

    updateSceneMock.mockClear();

    const presence: PresenceUser = {
      userId: "u2",
      name: "Sam",
      color: "#34D399",
      x: 42,
      y: 99,
      selectedIds: [],
      lastSeen: Date.now(),
    };
    roomState.others = { u2: presence };
    useWhiteboardRoomMock.mockImplementation(() => ({
      others: roomState.others,
      sendPresence: sendPresenceMock,
    }));

    // Force the same component instance to re-render so it re-invokes the
    // (mocked) hook and picks up the new `others` value.
    rerender(<WhiteboardEditor whiteboard={whiteboard} />);

    expect(updateSceneMock).toHaveBeenCalled();
    const lastCall = updateSceneMock.mock.calls[updateSceneMock.mock.calls.length - 1]?.[0] as {
      collaborators: Map<string, { pointer?: { x: number; y: number } }>;
    };
    expect(lastCall.collaborators).toBeInstanceOf(Map);
    expect(lastCall.collaborators.get("u2")?.pointer).toEqual(
      expect.objectContaining({ x: 42, y: 99 }),
    );
  });
});

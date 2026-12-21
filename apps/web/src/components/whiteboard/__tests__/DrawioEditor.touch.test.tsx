/**
 * Tablet touch usability — the drawio embed gets `touch=1` only on touch-primary
 * devices ((pointer: coarse)), which enables drawio's touch model (tap-hold to
 * select/move shapes, larger handles). Desktop/mouse keeps the mouse model.
 */
import type { ReactElement } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DrawioEditor } from "../DrawioEditor";
import type { Whiteboard } from "@axon/shared-types";

const DRAWIO_ORIGIN = "https://drawio.tellzm.com";

vi.mock("../../../hooks/useDrawioOrigin", () => ({
  useDrawioOrigin: () => DRAWIO_ORIGIN,
}));

vi.mock("../../../hooks/useDrawioCoedit", () => ({
  useDrawioCoedit: () => ({
    sendPatch: vi.fn(), sentMark: () => ({ id: "me", seq: 0 }), onRemotePatch: vi.fn(), onReplaced: vi.fn(),
    haveAllOf: vi.fn(), patchAnswered: vi.fn(), markResynced: vi.fn(), isDegraded: false,
  }),
}));
vi.mock("../../../hooks/useWhiteboardLock", () => ({
  useWhiteboardLock: () => ({ holderUserId: null, holderName: null, isHolder: false, acquire: vi.fn(), release: vi.fn(), takeover: vi.fn() }),
}));
vi.mock("../../../hooks/useWhiteboardRoom", () => ({ useWhiteboardRoom: () => ({ others: {}, sendPresence: vi.fn() }) }));
vi.mock("../../../hooks/useWhiteboards", () => ({
  useReplaceScene: () => ({ mutateAsync: vi.fn() }),
  useUpdateWhiteboardThumbnail: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("../../../stores/versions.store", () => ({ useVersionsStore: () => vi.fn() }));
vi.mock("../../../lib/socket", () => ({ useSocketEvent: () => {} }));
vi.mock("@edition/auth", () => ({
  useUser: () => ({
    isLoaded: true,
    isSignedIn: true,
    user: { id: "u1", firstName: "Adam", fullName: null, email: null, imageUrl: null },
  }),
}));

const whiteboard: Whiteboard = {
  sceneRevision: 0,
  id: "wb1", workspaceId: "ws1", kind: "diagram", title: "Test diagram",
  scene: { shapes: [], connections: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 }, schemaVersion: 1, drawioXml: undefined },
  thumbnailUrl: null, homePageId: null, homeBlockId: null, ownerId: "u1", callerAccess: "EDIT",
  createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
};

function renderWithClient(ui: ReactElement) {
  return render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);
}
function iframeSrc(container: HTMLElement): string {
  const el = container.querySelector("iframe");
  if (!el) throw new Error("no iframe");
  return el.getAttribute("src") ?? "";
}
function mockPointer(coarse: boolean) {
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q.includes("coarse") ? coarse : !coarse,
    media: q, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(),
    addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }));
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("DrawioEditor — tablet touch param", () => {
  it("sets touch=1 on a touch-primary device (pointer: coarse)", () => {
    mockPointer(true);
    const { container } = renderWithClient(<DrawioEditor whiteboard={whiteboard} />);
    expect(iframeSrc(container)).toContain("touch=1");
  });

  it("omits touch on a mouse-primary device (pointer: fine)", () => {
    mockPointer(false);
    const { container } = renderWithClient(<DrawioEditor whiteboard={whiteboard} />);
    expect(iframeSrc(container)).not.toContain("touch=1");
  });
});

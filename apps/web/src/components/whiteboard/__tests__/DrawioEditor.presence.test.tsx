/**
 * Feature 066 Phase 1, Task 7 — drawio presence avatars.
 *
 * drawio is an opaque self-hosted iframe — we cannot render cursors inside
 * it, so drawio gets presence *avatars* only (no live cursors, unlike
 * WhiteboardEditor/Excalidraw — see WhiteboardEditor.presence.test.tsx).
 * This test mocks `useWhiteboardRoom` (Task 4) to return two `others` and
 * asserts `PresenceAvatars` renders two avatar elements over the iframe.
 * The iframe itself is inert in jsdom — mount only, no postMessage exercised.
 */
import type { ReactElement } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DrawioEditor } from "../DrawioEditor";
import type { Whiteboard } from "@axon/shared-types";
import type { PresenceUser } from "../../../lib/whiteboard-presence";

const { sendPresenceMock, useWhiteboardRoomMock } = vi.hoisted(() => ({
  sendPresenceMock: vi.fn(),
  useWhiteboardRoomMock: vi.fn(),
}));

vi.mock("../../../hooks/useDrawioOrigin", () => ({
  useDrawioOrigin: () => "https://draw.example.test",
}));

vi.mock("../../../hooks/useWhiteboardRoom", () => ({
  useWhiteboardRoom: useWhiteboardRoomMock,
}));

vi.mock("../../../hooks/useWhiteboards", () => ({
  useReplaceScene: () => ({ mutateAsync: vi.fn() }),
  useUpdateWhiteboardThumbnail: () => ({ mutateAsync: vi.fn() }),
}));

vi.mock("../../../hooks/useWhiteboardLock", () => ({
  useWhiteboardLock: () => ({
    holderUserId: null,
    holderName: null,
    isHolder: false,
    acquire: vi.fn(),
    release: vi.fn(),
    takeover: vi.fn(),
  }),
}));

vi.mock("../../../lib/socket", () => ({
  useSocketEvent: () => {},
}));

// Feature 068 — DrawioEditor now uses the co-edit patch hook; stub it so this
// presence test doesn't need a live socket.
vi.mock("../../../hooks/useDrawioCoedit", () => ({
  useDrawioCoedit: () => ({
    sendPatch: vi.fn(), sentMark: () => ({ id: "me", seq: 0 }), onRemotePatch: vi.fn(), onReplaced: vi.fn(),
    haveAllOf: vi.fn(), patchAnswered: vi.fn(), markResynced: vi.fn(), isDegraded: false,
  }),
}));

vi.mock("@edition/auth", () => ({
  useUser: () => ({
    isLoaded: true,
    isSignedIn: true,
    user: { id: "u1", firstName: "Adam", fullName: "Adam Ahmed", email: null, imageUrl: null },
  }),
}));

vi.mock("../../../stores/versions.store", () => ({
  useVersionsStore: () => vi.fn(),
}));

function renderWithClient(ui: ReactElement) {
  const queryClient = new QueryClient();
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

const whiteboard: Whiteboard = {
  sceneRevision: 0,
  id: "wb1",
  workspaceId: "ws1",
  kind: "diagram",
  title: "Test diagram",
  scene: {
    shapes: [],
    connections: [],
    groups: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    schemaVersion: 1,
    drawioXml: undefined,
  },
  thumbnailUrl: null,
  homePageId: null,
  homeBlockId: null,
  ownerId: "u1",
  callerAccess: "EDIT",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const others: Record<string, PresenceUser> = {
  u2: {
    userId: "u2",
    name: "Sam",
    color: "#34D399",
    x: 0,
    y: 0,
    selectedIds: [],
    lastSeen: Date.now(),
  },
  u3: {
    userId: "u3",
    name: "Alex",
    color: "#60A5FA",
    x: 0,
    y: 0,
    selectedIds: [],
    lastSeen: Date.now(),
  },
};

describe("DrawioEditor — presence avatars", () => {
  beforeEach(() => {
    sendPresenceMock.mockClear();
    useWhiteboardRoomMock.mockImplementation(() => ({
      others,
      sendPresence: sendPresenceMock,
    }));
  });

  afterEach(() => {
    cleanup();
  });

  it("renders an avatar for each present user", () => {
    const { container } = renderWithClient(<DrawioEditor whiteboard={whiteboard} />);

    const avatars = container.querySelectorAll("[title='Sam'], [title='Alex']");
    expect(avatars.length).toBe(2);
  });

  it("still renders presence avatars under active co-editing (068 US3)", () => {
    // Presence (useWhiteboardRoom) is orthogonal to the patch relay — turning
    // co-edit on must not drop the avatar strip.
    vi.stubEnv("NEXT_PUBLIC_REALTIME_ENABLED", "true");
    const { container } = renderWithClient(<DrawioEditor whiteboard={whiteboard} />);

    const avatars = container.querySelectorAll("[title='Sam'], [title='Alex']");
    expect(avatars.length).toBe(2);
    vi.unstubAllEnvs();
  });
});

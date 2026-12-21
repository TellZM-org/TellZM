/**
 * Feature 066 Phase 3 introduced a drawio soft-lock (one editor at a time).
 * Feature 068 US1 REPLACES that default with true co-editing: everyone with
 * edit permission draws at once, and the lock is retained only as a degraded
 * fallback (engaged after repeated resync failure — Phase 4). So in the
 * default (non-degraded) mode the lock UI must NOT render, even when the lock
 * hook reports a holder. The degraded-fallback banner + Take over / Start
 * editing affordances are covered by Phase 4's tests.
 *
 * (These assertions previously verified the always-on single-editor banner;
 * they now guard that it's gone from the default path.)
 */
import type { ReactElement } from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DrawioEditor } from "../DrawioEditor";
import type { Whiteboard } from "@axon/shared-types";

function renderWithClient(ui: ReactElement) {
  const queryClient = new QueryClient();
  return render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

const { useWhiteboardLockMock, useWhiteboardRoomMock, useSocketEventMock, coeditState } = vi.hoisted(() => ({
  useWhiteboardLockMock: vi.fn(),
  useWhiteboardRoomMock: vi.fn(),
  useSocketEventMock: vi.fn(),
  coeditState: { isDegraded: false },
}));

vi.mock("../../../hooks/useDrawioOrigin", () => ({
  useDrawioOrigin: () => "https://drawio.tellzm.com",
}));

vi.mock("../../../hooks/useWhiteboardLock", () => ({ useWhiteboardLock: useWhiteboardLockMock }));
vi.mock("../../../hooks/useWhiteboardRoom", () => ({ useWhiteboardRoom: useWhiteboardRoomMock }));
vi.mock("../../../hooks/useDrawioCoedit", () => ({
  useDrawioCoedit: () => ({
    sendPatch: vi.fn(), sentMark: () => ({ id: "me", seq: 0 }), onRemotePatch: vi.fn(), onReplaced: vi.fn(),
    haveAllOf: vi.fn(), patchAnswered: vi.fn(), markResynced: vi.fn(), isDegraded: coeditState.isDegraded,
  }),
}));
vi.mock("../../../hooks/useWhiteboards", () => ({
  useReplaceScene: () => ({ mutateAsync: vi.fn() }),
  useUpdateWhiteboardThumbnail: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("../../../stores/versions.store", () => ({ useVersionsStore: () => vi.fn() }));
vi.mock("../../../lib/socket", () => ({ useSocketEvent: useSocketEventMock }));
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
  thumbnailUrl: null,
  homePageId: null,
  homeBlockId: null,
  ownerId: "u1",
  callerAccess: "EDIT",
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

describe("DrawioEditor — co-edit default suppresses the soft-lock UI (068 US1)", () => {
  beforeEach(() => {
    useSocketEventMock.mockClear();
    useWhiteboardRoomMock.mockImplementation(() => ({ others: {}, sendPresence: vi.fn() }));
    coeditState.isDegraded = false;
    vi.stubEnv("NEXT_PUBLIC_REALTIME_ENABLED", "true");
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
  });

  it("shows no 'is editing' banner or Take over even when the lock hook reports another holder", () => {
    useWhiteboardLockMock.mockImplementation(() => ({
      holderUserId: "u2",
      holderName: "Sam",
      isHolder: false,
      acquire: vi.fn(),
      release: vi.fn(),
      takeover: vi.fn(),
    }));

    renderWithClient(<DrawioEditor whiteboard={whiteboard} />);

    expect(screen.queryByText(/is editing/i)).toBeNull();
    expect(screen.queryByRole("button", { name: /take over/i })).toBeNull();
  });

  it("shows no 'Start editing' button on a free board (co-edit is always on)", () => {
    useWhiteboardLockMock.mockImplementation(() => ({
      holderUserId: null,
      holderName: null,
      isHolder: false,
      acquire: vi.fn(),
      release: vi.fn(),
      takeover: vi.fn(),
    }));

    renderWithClient(<DrawioEditor whiteboard={whiteboard} />);

    expect(screen.queryByRole("button", { name: /start editing/i })).toBeNull();
  });

  it("shows no lock affordances for a read-only viewer", () => {
    useWhiteboardLockMock.mockImplementation(() => ({
      holderUserId: null,
      holderName: null,
      isHolder: false,
      acquire: vi.fn(),
      release: vi.fn(),
      takeover: vi.fn(),
    }));

    renderWithClient(<DrawioEditor whiteboard={whiteboard} readOnly />);

    expect(screen.queryByRole("button", { name: /start editing/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /take over/i })).toBeNull();
  });

  describe("degraded fallback (068 US2) — the lock UI returns", () => {
    it("shows the holder banner + Take over when the co-edit session is degraded and someone else holds", () => {
      coeditState.isDegraded = true;
      useWhiteboardLockMock.mockImplementation(() => ({
        holderUserId: "u2", holderName: "Sam", isHolder: false,
        acquire: vi.fn(), release: vi.fn(), takeover: vi.fn(),
      }));

      renderWithClient(<DrawioEditor whiteboard={whiteboard} />);

      expect(screen.getByText(/Sam is editing/i)).toBeTruthy();
      expect(screen.getByRole("button", { name: /take over/i })).toBeTruthy();
    });

    it("shows Start editing when the co-edit session is degraded and the board is free", () => {
      coeditState.isDegraded = true;
      useWhiteboardLockMock.mockImplementation(() => ({
        holderUserId: null, holderName: null, isHolder: false,
        acquire: vi.fn(), release: vi.fn(), takeover: vi.fn(),
      }));

      renderWithClient(<DrawioEditor whiteboard={whiteboard} />);

      expect(screen.getByRole("button", { name: /start editing/i })).toBeTruthy();
    });
  });
});

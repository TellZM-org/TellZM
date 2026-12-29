// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, render, screen, waitFor, cleanup } from "@testing-library/react";

const { get } = vi.hoisted(() => ({
  get: vi.fn(),
}));

vi.mock("../../../lib/navigate", () => ({ assignLocation: vi.fn() }));
vi.mock("../../../lib/api-client", () => ({
  api: { get, patch: vi.fn(), post: vi.fn() },
}));

const handlers = vi.hoisted(() => new Map<string, (change: Record<string, unknown>) => void>());
vi.mock("../../../lib/socket", () => ({
  useSocketEvent: (event: string, handler: (change: Record<string, unknown>) => void) => void handlers.set(event, handler),
  useSocketReconnect: () => {},
}));

import { NotificationCenter } from "../NotificationCenter";

beforeEach(() => {
  get.mockReset();
  get.mockResolvedValue({ items: [], unreadCount: 4 });
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
});

afterEach(() => {
  cleanup();
});

describe("NotificationCenter unread badge", () => {
  it("shows the API unreadCount, not capped at one", async () => {
    render(<NotificationCenter />);
    await waitFor(() => {
      expect(screen.getByText("4")).toBeInTheDocument();
    });
  });

  it("shows 9+ when unread count exceeds 9", async () => {
    get.mockResolvedValue({ items: [], unreadCount: 120 });
    render(<NotificationCenter />);
    await waitFor(() => {
      expect(screen.getByText("9+")).toBeInTheDocument();
    });
  });

  it("reads the open list again when a project closed (spec 086)", async () => {
    const entry = { id: "n1", type: "x", title: "Budget changed", body: null, data: null, isRead: false, createdAt: new Date().toISOString() };
    get.mockResolvedValue({ items: [entry], unreadCount: 1 });
    render(<NotificationCenter />);
    fireEvent.click(screen.getByRole("button"));
    await screen.findByText("Budget changed");
    get.mockResolvedValue({ items: [{ ...entry, closed: true }], unreadCount: 1 });
    handlers.get("access:changed")?.({ workspaceId: "w1" });
    expect(await screen.findByText("About a project you cannot open")).toBeInTheDocument();
    expect(screen.queryByText("Budget changed")).toBeNull();
  });
});

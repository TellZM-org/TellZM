// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";

const { get } = vi.hoisted(() => ({
  get: vi.fn(),
}));

vi.mock("../../../lib/navigate", () => ({ assignLocation: vi.fn() }));
vi.mock("../../../lib/api-client", () => ({
  api: { get, patch: vi.fn(), post: vi.fn() },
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
});
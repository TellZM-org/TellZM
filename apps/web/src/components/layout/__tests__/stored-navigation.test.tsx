/** A notification or a recent search result navigates only to a safe stored address. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render as renderBare, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const assignLocation = vi.fn();
const pushMock = vi.fn();

vi.mock("../../../lib/navigate", () => ({ assignLocation: (href: string) => assignLocation(href) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: pushMock, replace: vi.fn() }) }));
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => null }));
vi.mock("../../../lib/api-client", () => ({
  api: {
    get: vi.fn(async (path: string) => path.endsWith("/members") ? [] : ({
      id: "u1",
      items: [
        { id: "n1", type: "x", title: "Safe page", body: null, data: { url: "/acme/pages/p1" }, isRead: true, createdAt: "2026-12-01T00:00:00.000Z" },
        { id: "n2", type: "x", title: "Hostile", body: null, data: { url: "javascript:alert(1)" }, isRead: true, createdAt: "2026-12-01T00:00:00.000Z" },
        { id: "n3", type: "x", title: "Other site", body: null, data: { url: "https://example.com/x" }, isRead: true, createdAt: "2026-12-01T00:00:00.000Z" },
      ],
    })),
    post: vi.fn(async () => ({})),
    patch: vi.fn(async () => ({})),
  },
  ApiError: class ApiError extends Error {},
}));

import { NotificationCenter } from "../NotificationCenter";
import { CommandPalette } from "../CommandPalette";

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderBare(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  assignLocation.mockReset();
  pushMock.mockReset();
  localStorage.clear();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ data: [] }) }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("NotificationCenter", () => {
  it("goes to a safe address and ignores any other", async () => {
    render(<NotificationCenter />);
    fireEvent.click(screen.getByRole("button"));
    fireEvent.click(await screen.findByText("Hostile"));
    fireEvent.click(screen.getByText("Safe page"));
    fireEvent.click(screen.getByText("Other site"));
    expect(assignLocation.mock.calls.map((call) => call[0])).toEqual(["/acme/pages/p1", "https://example.com/x"]);
  });
});

describe("CommandPalette", () => {
  it("does not go to a stored recent result whose address is unsafe", async () => {
    localStorage.setItem(
      "axon-recent-items:u1:w1",
      JSON.stringify([
        { id: "r1", type: "task", title: "Hostile recent", url: "javascript:alert(1)" },
        { id: "r2", type: "task", title: "Docs recent", url: "https://example.com/docs" },
      ]),
    );
    render(<CommandPalette workspaceSlug="acme" workspaceId="w1" />);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    fireEvent.click(await screen.findByText("Hostile recent"));
    expect(assignLocation).not.toHaveBeenCalled();
    expect(pushMock).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    fireEvent.click(await screen.findByText("Docs recent"));
    expect(assignLocation.mock.calls.map((call) => call[0])).toEqual(["https://example.com/docs"]);
  });
});

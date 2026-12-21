import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../../../lib/api-client";
import { TaskWatchSection } from "../TaskWatchSection";

vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() } };
});

// The caller is "u1" (Dana) in every test.
vi.mock("../../../hooks/useWorkspace", () => ({
  useMe: () => ({ data: { id: "u1", name: "Dana", email: "dana@example.com" } }),
}));

const WHEN = "2026-12-18T09:00:00.000Z";

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <TaskWatchSection taskId="t1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.get).mockReset();
  vi.mocked(api.post).mockReset();
  vi.mocked(api.delete).mockReset();
});

afterEach(cleanup);

describe("TaskWatchSection (spec 080 T120)", () => {
  it("offers Watch, not pressed, and says no one watches a task with no watchers", async () => {
    vi.mocked(api.get).mockResolvedValue([]);
    renderSection();

    const button = await screen.findByRole("button", { name: "Follow" });
    expect(button.getAttribute("aria-pressed")).toBe("false");
    expect(await screen.findByText("No one is following this task")).toBeDefined();
  });

  it("adds the caller as a watcher, and the label changes to Watching", async () => {
    vi.mocked(api.get).mockResolvedValueOnce([]).mockResolvedValue([{ userId: "u1", name: "Dana", createdAt: WHEN }]);
    vi.mocked(api.post).mockResolvedValue({ userId: "u1", name: "Dana", createdAt: WHEN });
    renderSection();

    fireEvent.click(await screen.findByRole("button", { name: "Follow" }));

    expect(await screen.findByRole("button", { name: "Following" })).toBeDefined();
    expect(api.post).toHaveBeenCalledWith("/tasks/t1/watchers", { userId: "u1" });
  });

  it("lists the watchers by name, and removes the caller's own watch from Watching", async () => {
    vi.mocked(api.get)
      .mockResolvedValueOnce([
        { userId: "u1", name: "Dana", createdAt: WHEN },
        { userId: "u2", name: "Sami", createdAt: WHEN },
      ])
      .mockResolvedValue([{ userId: "u2", name: "Sami", createdAt: WHEN }]);
    vi.mocked(api.delete).mockResolvedValue({ deleted: true });
    renderSection();

    expect(await screen.findByRole("list", { name: "Followers" })).toBeDefined();
    expect(screen.getByText("Sami")).toBeDefined();

    fireEvent.click(await screen.findByRole("button", { name: "Following" }));

    await waitFor(() => expect(api.delete).toHaveBeenCalledWith("/tasks/t1/watchers/u1"));
    expect(await screen.findByRole("button", { name: "Follow" })).toBeDefined();
  });

  it("puts the list back and says so when the server refuses the watch", async () => {
    vi.mocked(api.get).mockResolvedValue([]);
    vi.mocked(api.post).mockRejectedValue(new Error("refused"));
    renderSection();

    fireEvent.click(await screen.findByRole("button", { name: "Follow" }));

    expect(await screen.findByRole("alert")).toBeDefined();
    expect(await screen.findByRole("button", { name: "Follow" })).toBeDefined();
    expect(screen.getByText("No one is following this task")).toBeDefined();
  });
});

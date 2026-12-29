// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render as renderBare, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const { get } = vi.hoisted(() => ({
  get: vi.fn(),
}));

vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("../../../lib/api-client", () => ({
  api: { get },
}));

import { rightsAnswer } from "../../../__tests__/work-rights";
import { CommandPalette } from "../CommandPalette";

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderBare(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe("CommandPalette workspace search", () => {
  afterEach(cleanup);
  beforeEach(() => {
    get.mockReset();
    get.mockImplementation(async (path: string) => {
      if (path.includes("/tasks")) return [{ id: "t1", title: "Fix bug", projectId: "p1" }];
      if (path.includes("/projects") && path.includes("search")) {
        return [{ id: "p1", name: "Alpha" }];
      }
      if (path.includes("/pages/search")) return [{ id: "pg1", title: "Notes" }];
      if (path.includes("form-process-instances")) {
        return { items: [{ id: "i1", masterName: "Case", templateName: "T", activeStageLabels: [] }] };
      }
      return [];
    });
  });

  it("queries workspace APIs and shows mixed result types", async () => {
    render(<CommandPalette workspaceSlug="acme" workspaceId="ws-1" />);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = await screen.findByPlaceholderText(/search tasks/i);
    fireEvent.change(input, { target: { value: "fix" } });
    await waitFor(() => {
      expect(screen.getByText("Fix bug")).toBeInTheDocument();
    });
    expect(screen.getByText("Alpha")).toBeInTheDocument();
    expect(screen.getByText("Notes")).toBeInTheDocument();
    expect(screen.getByText("Case")).toBeInTheDocument();
    expect(get).toHaveBeenCalledWith(expect.stringContaining("/workspaces/ws-1/tasks"));
    expect(get).toHaveBeenCalledWith(expect.stringContaining("/workspaces/ws-1/projects"));
  });

  it.each([[false, 0], [true, 1]])("offers a new task when the role allows one: %s (spec 088)", async (may, count) => {
    const search = get.getMockImplementation()!;
    get.mockImplementation(async (path: string) => (path.endsWith("/my-capabilities") ? rightsAnswer({ create_tasks: may }) : search(path)));
    render(<CommandPalette workspaceSlug="acme" workspaceId="ws-1" />);
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    fireEvent.change(await screen.findByPlaceholderText(/search tasks/i), { target: { value: "task" } });
    await waitFor(() => expect(screen.queryAllByText("Create task")).toHaveLength(count));
  });
});

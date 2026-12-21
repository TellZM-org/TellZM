import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { api } from "../../../lib/api-client";
import { ask } from "../../../lib/question";
import { WorkflowList } from "../WorkflowList";

// The row's menu is Radix's dropdown, which opens on a real pointer sequence that jsdom does not
// send. A stand-in that always renders its items keeps this test on the confirmation alone.
vi.mock("@radix-ui/react-dropdown-menu", () => ({
  Root: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Trigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  Portal: ({ children }: { children: ReactNode }) => <>{children}</>,
  Content: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Item: ({ children, onSelect }: { children: ReactNode; onSelect?: () => void }) => (
    <button type="button" role="menuitem" onClick={() => onSelect?.()}>
      {children}
    </button>
  ),
}));

vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, delete: vi.fn(), patch: vi.fn(), post: vi.fn() } };
});

vi.mock("../../../lib/question", () => ({ ask: vi.fn() }));

const workflows = [{ id: "wf-1", name: "Weekly", isActive: true, rulesCount: 1, lastRunAt: null, runCount: 0 }];

function renderList() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <WorkflowList workflows={workflows} workspaceId="ws-1" workflowPath={(id) => `/acme/workflows/${id}`} canEdit />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.delete).mockReset();
  vi.mocked(ask).mockReset();
});

afterEach(cleanup);

describe("deleting a workflow from the list", () => {
  it("asks first, and deletes only when the person confirms", async () => {
    vi.mocked(ask).mockResolvedValue(true);
    vi.mocked(api.delete).mockResolvedValue({ deleted: true });
    renderList();

    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));

    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ title: "Delete “Weekly”?", tone: "danger" }));
    await waitFor(() => expect(api.delete).toHaveBeenCalledWith("/workflows/wf-1"));
  });

  it("does not delete when the person keeps it", async () => {
    vi.mocked(ask).mockResolvedValue(false);
    renderList();

    fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));

    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(api.delete).not.toHaveBeenCalled();
  });
});

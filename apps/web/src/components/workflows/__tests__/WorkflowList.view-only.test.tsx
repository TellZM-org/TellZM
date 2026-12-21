import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { api } from "../../../lib/api-client";
import { WorkflowList } from "../WorkflowList";

// SC-009: a member without `manage_workflows` sees the list, not the controls that change it.
// The row's menu is Radix's dropdown, which jsdom does not open on its own. A stand-in renders
// its items, so the tests can tell whether the menu is there at all.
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

const WORKFLOWS = [
  { id: "wf-1", name: "Weekly", isActive: true, rulesCount: 1, lastRunAt: null, runCount: 0 },
  { id: "wf-2", name: "Monthly", isActive: false, rulesCount: 2, lastRunAt: null, runCount: 0 },
];

function renderList(options: { canEdit?: boolean; workflows?: typeof WORKFLOWS } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <WorkflowList
        workflows={options.workflows ?? WORKFLOWS}
        workspaceId="ws-1"
        workflowPath={(id) => `/acme/workflows/${id}`}
        canEdit={options.canEdit}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.patch).mockReset();
  vi.mocked(api.delete).mockReset();
});

afterEach(cleanup);

describe("the workflows list without manage_workflows", () => {
  it("offers no New Workflow button", () => {
    renderList({ canEdit: false });
    expect(screen.queryByRole("button", { name: "New Workflow" })).toBeNull();
  });

  it("offers no New Workflow button on the empty list either", () => {
    renderList({ canEdit: false, workflows: [] });
    expect(screen.getByText("No workflows yet")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "New Workflow" })).toBeNull();
  });

  it("shows each Active state read-only, and a click changes nothing", () => {
    renderList({ canEdit: false });

    const on = screen.getByRole("switch", { name: "Active: on" });
    const off = screen.getByRole("switch", { name: "Active: off" });
    expect(on.getAttribute("aria-checked")).toBe("true");
    expect(off.getAttribute("aria-checked")).toBe("false");
    expect(on.getAttribute("aria-disabled")).toBe("true");
    // Not a button at all, so it cannot be focused or pressed to send a change.
    expect(on.tagName).toBe("SPAN");

    fireEvent.click(on);
    fireEvent.click(off);
    expect(api.patch).not.toHaveBeenCalled();
  });

  it("has no Edit or Delete menu on any row", () => {
    renderList({ canEdit: false });
    expect(screen.queryByRole("menuitem", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("menuitem", { name: "Delete" })).toBeNull();
    expect(screen.queryAllByRole("menuitem")).toHaveLength(0);
  });

  it("still lets the person open a workflow to view it", () => {
    renderList({ canEdit: false });
    expect(screen.getByRole("button", { name: "Weekly" })).toBeTruthy();
  });
});

describe("the workflows list with manage_workflows", () => {
  it("keeps the New Workflow button, the working switch and the menu", () => {
    renderList({ canEdit: true });

    expect(screen.getByRole("button", { name: "New Workflow" })).toBeTruthy();
    const switches = screen.getAllByRole("switch");
    expect(switches).toHaveLength(2);
    expect(switches.every((element) => element.tagName === "BUTTON")).toBe(true);
    expect(screen.getAllByRole("menuitem")).toHaveLength(4);
  });
});

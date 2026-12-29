import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProcessChecklistsPage from "../page";
import { routeParams } from "../../../../../src/__tests__/route-params";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));
// What the role reaches, set per test.
const who = { canEdit: false, reachesMaker: false };
vi.mock("../../../../../src/hooks/useWorkspace", () => ({ useWorkspaceBySlug: () => ({ data: { id: "w1" } }) }));
vi.mock("../../../../../src/hooks/useProcessChecklists", () => ({
  useChecklistTemplates: () => ({
    data: [{ id: "c1", name: "Open the garden", description: null, isActive: true, archivedAt: null, createdById: "u2", _count: { items: 2, runs: 0 } }],
    isLoading: false,
  }),
  useCreateChecklistTemplate: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteChecklistTemplate: () => ({ mutate: vi.fn() }),
  useStartChecklistRun: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("../../../../../src/hooks/useCapabilities", () => ({
  useMyCapabilities: () => ({ hasCapability: (c: string) => c === "edit_processes" && who.canEdit }),
  useReach: () => () => (who.reachesMaker ? undefined : "Your role allows this only for your own checklists."),
}));

afterEach(() => {
  cleanup();
  who.canEdit = false;
  who.reachesMaker = false;
});

function show() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ProcessChecklistsPage params={routeParams({ workspaceSlug: "main" })} />
    </QueryClientProvider>,
  );
}

describe("process checklists create", () => {
  it("hides New checklist when the member cannot edit processes", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ProcessChecklistsPage params={routeParams({ workspaceSlug: "main" })} />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole("button", { name: /New checklist/i })).toBeNull();
  });

  it("shows it to everybody whose role edits processes; deleting follows the reach to the maker", () => {
    who.canEdit = true;
    show();
    expect(screen.getByRole("button", { name: /New checklist/i })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Delete Open the garden" })).toBeNull();
    cleanup();
    who.reachesMaker = true;
    show();
    expect(screen.getByRole("button", { name: "Delete Open the garden" })).toBeTruthy();
  });
});

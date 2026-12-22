import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ProcessChecklistsPage from "../page";
import { routeParams } from "../../../../../src/__tests__/route-params";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));
// The person's role in the workspace and whether the role has edit_processes, set per test.
const who = { role: "MEMBER", canEdit: false };
vi.mock("../../../../../src/hooks/useWorkspace", () => ({
  useWorkspaceBySlug: () => ({ data: { id: "w1" } }),
  useMe: () => ({ data: { id: "me" } }),
  useWorkspaceMembers: () => ({ data: [{ userId: "me", role: who.role }] }),
}));
vi.mock("../../../../../src/hooks/useProcessChecklists", () => ({
  useChecklistTemplates: () => ({
    data: [{ id: "c1", name: "Open the garden", description: null, isActive: true, archivedAt: null, _count: { items: 2, runs: 0 } }],
    isLoading: false,
  }),
  useCreateChecklistTemplate: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteChecklistTemplate: () => ({ mutate: vi.fn() }),
  useStartChecklistRun: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("../../../../../src/hooks/useCapabilities", () => ({
  useMyCapabilities: () => ({ hasCapability: (c: string) => c === "edit_processes" && who.canEdit }),
}));

afterEach(() => {
  cleanup();
  who.role = "MEMBER";
  who.canEdit = false;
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

  it("hides it for a member whose role has the right: the server makes checklists for an owner or admin only", () => {
    who.canEdit = true;
    show();
    expect(screen.queryByRole("button", { name: /New checklist/i })).toBeNull();
    expect(screen.queryByRole("button", { name: "Delete Open the garden" })).toBeNull();
  });

  it("shows it to an admin with the right", () => {
    who.canEdit = true;
    who.role = "ADMIN";
    show();
    expect(screen.getByRole("button", { name: /New checklist/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete Open the garden" })).toBeTruthy();
  });
});

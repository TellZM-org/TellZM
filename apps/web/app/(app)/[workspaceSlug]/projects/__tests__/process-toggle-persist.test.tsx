import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ProjectsIndexPage from "../page";
import { routeParams } from "../../../../../src/__tests__/route-params";

const apiGet = vi.hoisted(() => vi.fn());

vi.mock("../../../../../src/lib/api-client", async (orig) => ({
  ...(await orig<object>()),
  api: { get: apiGet, post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));
vi.mock("../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));
vi.mock("../../../../../src/hooks/useCapabilities", () => ({
  useMyCapabilities: () => ({ hasCapability: () => false }),
}));
vi.mock("../../../../../src/lib/hidden-features", () => ({ isFeatureHidden: () => false }));
vi.mock("../../../../../src/components/dashboard/CreateProjectDialog", () => ({
  CreateProjectDialog: () => null,
}));
vi.mock("../../../../../src/hooks/useWorkspace", () => ({
  useWorkspaces: () => ({
    data: [{ id: "ws-1", slug: "main", name: "Main" }],
  }),
  useWorkspaceMembers: () => ({ data: [] }),
}));

const processProject = {
  id: "p1",
  name: "Spawned",
  description: null,
  color: null,
  status: "ACTIVE",
  processTemplateId: "tpl-1",
};

beforeEach(() => {
  localStorage.clear();
  apiGet.mockReset();
  apiGet.mockImplementation(async (path: string) => {
    if (path.includes("includeProcess=true")) {
      return [processProject, { id: "p2", name: "Plain", description: null, color: null, status: "ACTIVE" }];
    }
    return [{ id: "p2", name: "Plain", description: null, color: null, status: "ACTIVE" }];
  });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("projects process toggle", () => {
  it("persists show process projects in localStorage and shows hidden count", async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <ProjectsIndexPage params={routeParams({ workspaceSlug: "main" })} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("1 process project hidden")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox"));
    await waitFor(() => {
      expect(localStorage.getItem("projects:includeProcess:ws-1")).toBe("1");
    });
  });
});
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render as renderBare, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const pathname = vi.hoisted(() => ({ value: "/profile" }));

vi.mock("next/navigation", () => ({
  usePathname: () => pathname.value,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("../../../hooks/useCompanySlug", () => ({
  useCompanySlug: () => null,
}));

vi.mock("../../../hooks/useWorkspace", () => ({
  useIsGuest: () => false,
  useWorkspaces: () => ({ data: [{ id: "ws-1", slug: "acme" }, { id: "ws-2", slug: "beta" }] }),
}));

vi.mock("../WorkspaceSwitcher", () => ({
  WorkspaceSwitcher: () => <div data-testid="workspace-switcher" />,
}));

vi.mock("../../gtd/GtdQuickAdd", () => ({
  GtdQuickAdd: () => null,
}));

vi.mock("../../../lib/api-client", () => ({
  api: {
    get: vi.fn(),
  },
}));

import { api } from "../../../lib/api-client";
import { Sidebar } from "../Sidebar";

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderBare(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  pathname.value = "/profile";
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  });
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === "/users/me") return { isSystemAdmin: false };
    return [];
  });
});

afterEach(() => cleanup());

describe("Sidebar on app-level routes", () => {
  it("builds workspace nav links from the last workspace, not #", async () => {
    window.localStorage.setItem("tellzm:lastWorkspaceSlug", "beta");
    render(<Sidebar />);
    const projects = await screen.findByRole("link", { name: /projects/i });
    await waitFor(() => expect(projects).toHaveAttribute("href", "/beta/projects"));
  });

  it("shows spaces and pages of the workspace, and reads them again when they are out of date", async () => {
    pathname.value = "/acme/work";
    let pageTitle = "Plan";
    vi.mocked(api.get).mockImplementation(async (path: string) => {
      if (path === "/workspaces/ws-1/spaces") return [{ id: "s1", name: "Support" }];
      if (path.startsWith("/workspaces/ws-1/pages")) return { items: [{ id: "pg", title: pageTitle }] };
      if (path.endsWith("/my-capabilities")) return { capabilities: { view_projects: "none" } };
      return [];
    });
    const client = new QueryClient();
    renderBare(<QueryClientProvider client={client}><Sidebar /></QueryClientProvider>);
    expect(await screen.findByText("Support")).toBeInTheDocument();
    expect(await screen.findByText("Plan")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("link", { name: "Projects" })).toBeNull());
    pageTitle = "Plan 2";
    await client.invalidateQueries();
    expect(await screen.findByText("Plan 2")).toBeInTheDocument();
  });
});

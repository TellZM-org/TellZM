// @vitest-environment jsdom
/** Spec 086 T065: with "None" for View Projects the menu has no projects. */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const rights = vi.hoisted(() => ({ view_projects: "none" }));
vi.mock("next/navigation", () => ({ usePathname: () => "/ws/work", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => null }));
vi.mock("../../../hooks/useCompanies", () => ({ useMyCompanies: () => ({ data: [] }) }));
vi.mock("../WorkspaceSwitcher", () => ({ WorkspaceSwitcher: () => null }));
vi.mock("../../gtd/GtdQuickAdd", () => ({ GtdQuickAdd: () => null }));
vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  const get = async (path: string) => {
    if (path === "/workspaces") return [{ id: "w1", slug: "ws", name: "Work" }];
    if (path.endsWith("/my-capabilities")) return { capabilities: { ...rights, view_forms: "workspace" }, teamRoles: [], hasOpenProjects: false };
    return [];
  };
  return { ...actual, api: { ...actual.api, get } };
});

import { Sidebar } from "../Sidebar";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
afterEach(cleanup);

it.each([["none", false], ["own", true]])("view projects %s", async (scope, shown) => {
  rights.view_projects = scope;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><Sidebar /></QueryClientProvider>);
  await screen.findAllByRole("link", { name: "Forms" });
  await waitFor(() => expect(screen.queryAllByRole("link", { name: "Projects" }).length > 0).toBe(shown));
});

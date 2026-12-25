// @vitest-environment jsdom
/** Data tables are closed to guests, so their menu does not offer them. */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const me = vi.hoisted(() => ({ role: "GUEST" }));
vi.mock("next/navigation", () => ({ usePathname: () => "/ws/work", useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => null }));
vi.mock("../../../hooks/useCompanies", () => ({ useMyCompanies: () => ({ data: [] }) }));
vi.mock("../WorkspaceSwitcher", () => ({ WorkspaceSwitcher: () => null }));
vi.mock("../../gtd/GtdQuickAdd", () => ({ GtdQuickAdd: () => null }));
vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  const get = async (path: string) => {
    if (path === "/workspaces") return [{ id: "w1", slug: "ws", name: "Work" }];
    if (path === "/users/me") return { id: "u1" };
    if (path === "/workspaces/w1/members") return [{ userId: "u1", role: me.role }];
    if (path.endsWith("/my-capabilities")) return { capabilities: {}, teamRoles: [], hasOpenProjects: false };
    return [];
  };
  return { ...actual, api: { ...actual.api, get } };
});

import { Sidebar } from "../Sidebar";

vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
afterEach(cleanup);

it.each([["GUEST", false], ["MEMBER", true]])("%s: data in the menu %s", async (role, shown) => {
  me.role = role;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><Sidebar /></QueryClientProvider>);
  await waitFor(() => expect(client.getQueryData(["members", "w1"])).toBeTruthy());
  await waitFor(() => expect(screen.queryAllByRole("link", { name: "Data" }).length > 0).toBe(shown));
  expect(screen.queryAllByRole("link", { name: "Forms" }).length).toBeGreaterThan(0);
});

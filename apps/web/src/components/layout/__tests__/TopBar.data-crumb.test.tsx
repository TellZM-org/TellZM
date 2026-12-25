import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../../../lib/api-client";
import { TopBar } from "../TopBar";

const route = vi.hoisted(() => ({ pathname: "" }));

vi.mock("next/navigation", () => ({
  usePathname: () => route.pathname,
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@edition/auth", () => ({
  useSignOut: () => vi.fn(),
  useUser: () => ({ isLoaded: true, isSignedIn: false, user: null }),
}));

vi.mock("../../../hooks/useActiveCompany", () => ({
  useActiveCompany: () => ({ companies: [], active: null, setActive: vi.fn() }),
}));

vi.mock("../../../hooks/useWorkspace", () => ({
  useIsGuest: () => false,
  useWorkspaces: () => ({ data: [{ id: "ws-1", slug: "acme", name: "Acme", companyId: "c-1" }] }),
}));

vi.mock("../NotificationCenter", () => ({ NotificationCenter: () => null }));
vi.mock("../../process/StartProcessPalette", () => ({ StartProcessPalette: () => null }));
vi.mock("../../theme/ThemeSwitcher", () => ({ ThemeSwitcherItems: () => null }));

vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: vi.fn() } };
});

beforeEach(() => {
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === "/base-tables/tbl1") return { id: "tbl1", name: "Customers" };
    if (path === "/base-views/view1") return { id: "view1", name: "All rows" };
    return {};
  });
});

afterEach(() => cleanup());

describe("data table breadcrumbs", () => {
  it("shows table and view names instead of raw ids", async () => {
    route.pathname = "/acme/data/tbl1/view1";
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <TopBar />
      </QueryClientProvider>,
    );
    expect(await screen.findByTitle("Customers")).toBeInTheDocument();
    expect(screen.getByText("All rows")).toBeInTheDocument();
    expect(screen.queryByText("tbl1")).toBeNull();
    expect(screen.queryByText("view1")).toBeNull();
  });
});
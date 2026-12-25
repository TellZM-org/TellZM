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
  return { ...actual, api: { ...actual.api, get: vi.fn().mockResolvedValue({}) } };
});

function renderAt(pathname: string) {
  route.pathname = pathname;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TopBar />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.get).mockReset();
  vi.mocked(api.get).mockResolvedValue({});
});

afterEach(cleanup);

describe("breadcrumb segment labels", () => {
  it('shows "APIs" for the apis module', () => {
    renderAt("/acme/apis");
    expect(screen.getByTitle("APIs")).toBeInTheDocument();
  });

  it('shows "MCP access" for the mcp-access settings tab', () => {
    renderAt("/acme/settings/mcp-access");
    expect(screen.getByTitle("MCP access")).toBeInTheDocument();
  });
});

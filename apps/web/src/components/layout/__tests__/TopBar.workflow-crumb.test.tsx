import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../../../lib/api-client";
import { TopBar } from "../TopBar";

// UI-D11: the breadcrumb of a workflow page names the workflow, not its raw id. The shell's
// other pieces (Clerk, the workspace list, the notification bell, the palettes) are stubbed, so
// only the crumbs are under test.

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
  useWorkspaces: () => ({ data: [{ id: "ws-1", slug: "ws", name: "Ops", companyId: "c-1" }] }),
}));

vi.mock("../NotificationCenter", () => ({ NotificationCenter: () => null }));
vi.mock("../../process/StartProcessPalette", () => ({ StartProcessPalette: () => null }));
vi.mock("../../theme/ThemeSwitcher", () => ({ ThemeSwitcherItems: () => null }));

vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: vi.fn() } };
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
  vi.mocked(api.get).mockImplementation((path: string) =>
    Promise.resolve(path === "/workflows/wf-1" ? { id: "wf-1", name: "Weekly digest" } : {}),
  );
});

afterEach(cleanup);

describe("the breadcrumb of a workflow", () => {
  it("names the workflow instead of showing its raw id", async () => {
    renderAt("/ws/workflows/wf-1");

    expect(await screen.findByText("Weekly digest")).toBeTruthy();
    expect(screen.queryByText("Wf-1")).toBeNull();
    expect(api.get).toHaveBeenCalledWith("/workflows/wf-1");
  });

  it("links the workflow crumb to the workflow when a page sits under it", async () => {
    renderAt("/ws/workflows/wf-1/runs");

    const link = await screen.findByRole("link", { name: "Weekly digest" });
    expect(link.getAttribute("href")).toBe("/ws/workflows/wf-1");
    expect(screen.getByText("Runs")).toBeTruthy();
  });

  it("does not look up the approvals queue as a workflow", async () => {
    renderAt("/ws/workflows/approvals");

    await screen.findByText("Approvals");
    expect(api.get).not.toHaveBeenCalledWith("/workflows/approvals");
  });
});

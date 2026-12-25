import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../../../lib/api-client";
import { TopBar } from "../TopBar";

const route = vi.hoisted(() => ({ pathname: "/acme/main/process-checklist-runs/run-1" }));

vi.mock("next/navigation", () => ({
  usePathname: () => route.pathname,
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@edition/auth", () => ({
  useSignOut: () => vi.fn(),
  useUser: () => ({ isLoaded: true, isSignedIn: true, user: { id: "u1" } }),
}));
vi.mock("../../../hooks/useActiveCompany", () => ({
  useActiveCompany: () => ({ companies: [], active: null, setActive: vi.fn() }),
}));
vi.mock("../../../hooks/useWorkspace", () => ({
  useIsGuest: () => false,
  useWorkspaces: () => ({ data: [{ id: "ws-1", slug: "main", name: "Main", companyId: null }] }),
}));
vi.mock("../NotificationCenter", () => ({ NotificationCenter: () => null }));
vi.mock("../../process/StartProcessPalette", () => ({ StartProcessPalette: () => null }));
vi.mock("../../theme/ThemeSwitcher", () => ({ ThemeSwitcherItems: () => null }));
vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: vi.fn().mockResolvedValue({}) } };
});

beforeEach(() => {
  vi.mocked(api.get).mockResolvedValue({});
});

afterEach(() => cleanup());

describe("TopBar process checklist runs crumb", () => {
  it("links Process Checklists to the checklist list instead of a missing route", () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TopBar />
      </QueryClientProvider>,
    );
    const crumb = screen.getByRole("link", { name: "Process Checklists" });
    expect(crumb.getAttribute("href")).toBe("/acme/main/process-checklists");
  });
});
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const pathname = vi.hoisted(() => ({ value: "/profile" }));

vi.mock("next/navigation", () => ({
  usePathname: () => pathname.value,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("../../../hooks/useCompanySlug", () => ({
  useCompanySlug: () => null,
}));

vi.mock("../../../hooks/useWorkspace", () => ({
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
});
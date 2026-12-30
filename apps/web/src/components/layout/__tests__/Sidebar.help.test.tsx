// @vitest-environment jsdom
import { HAS_CLOUD_TREE } from "../../../__tests__/edition-presence";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render as renderBare, screen, fireEvent } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("next/navigation", () => ({
  usePathname: () => "/acme/work",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("../../../hooks/useCompanySlug", () => ({
  useCompanySlug: () => null,
}));

vi.mock("../../../hooks/useCompanies", () => ({
  useMyCompanies: () => ({ data: [] }),
}));

vi.mock("../../../hooks/useWorkspace", () => ({
  useIsGuest: () => false,
  useWorkspaces: () => ({ data: [{ id: "ws-1", slug: "acme" }, { id: "ws-2", slug: "beta" }] }),
}));

vi.mock("../WorkspaceSwitcher", () => ({
  WorkspaceSwitcher: () => <div data-testid="workspace-switcher" />,
}));

vi.mock("../../gtd/GtdQuickAdd", () => ({
  GtdQuickAdd: () => <div data-testid="gtd-quick-add" />,
}));

vi.mock("../../../lib/api-client", () => ({
  api: {
    get: vi.fn().mockRejectedValue(new Error("stub")),
  },
}));

import { Sidebar } from "../Sidebar";

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderBare(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const EXPECTED_HELP_HREFS = [
  "/docs/help/getting-started",
  ...(HAS_CLOUD_TREE ? ["/docs/help/plans-and-billing"] : []),
  "/docs/help/seats-and-invites",
  "/docs/help/connecting-an-assistant",
  ...(HAS_CLOUD_TREE ? ["/contact"] : []),
];

beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("T177 — Sidebar Help menu", () => {
  it("renders a keyboard-focusable Help trigger and opens all help pages of the edition via keyboard", async () => {
    render(<Sidebar />);

    const trigger = screen.getByRole("button", { name: /help/i });
    expect(trigger).toBeInTheDocument();
    expect(trigger.tabIndex).toBeGreaterThanOrEqual(0);

    // Open menu using keyboard (Radix DropdownMenu opens on Enter / ArrowDown)
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "Enter" });

    for (const href of EXPECTED_HELP_HREFS) {
      const link = await screen.findByRole("menuitem", {
        name: (_name, el) => el.getAttribute("href") === href,
      });
      expect(link).toBeInTheDocument();
      expect(link.getAttribute("href")).toBe(href);
    }

    // Escape closes the menu
    fireEvent.keyDown(document.activeElement ?? trigger, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("keeps an accessible Help button when the sidebar is collapsed", () => {
    localStorage.setItem("sidebar:collapsed", "true");
    localStorage.setItem("sidebar:userToggled", "1");

    render(<Sidebar />);

    const trigger = screen.getByRole("button", { name: /help/i });
    expect(trigger).toBeInTheDocument();
    expect(trigger.getAttribute("aria-label")).toBe("Help");
  });

  it.each(["false", "true"])("always shows Help in the accent colour (menu folded: %s)", (isFolded) => {
    localStorage.setItem("sidebar:collapsed", isFolded);
    localStorage.setItem("sidebar:userToggled", "1");

    render(<Sidebar />);

    expect(screen.getByRole("button", { name: "Help" }).className.split(" ")).toEqual(
      expect.arrayContaining(["text-accent", "bg-accent/10"]),
    );
  });
});

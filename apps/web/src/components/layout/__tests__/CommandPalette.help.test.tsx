// @vitest-environment jsdom
import { HAS_CLOUD_TREE } from "../../../__tests__/edition-presence";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render as renderBare, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const pushMock = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: pushMock, replace: vi.fn() }),
}));

vi.mock("../../../hooks/useCompanySlug", () => ({
  useCompanySlug: () => null,
}));

import { CommandPalette } from "../CommandPalette";

function render(ui: React.ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderBare(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const EXPECTED_HELP_TITLES = [
  "Getting started",
  ...(HAS_CLOUD_TREE ? ["Plans, prices and billing", "Seats and invites"] : ["Inviting people"]),
  "Connecting an assistant",
  ...(HAS_CLOUD_TREE ? ["Contact support"] : []),
];

beforeEach(() => {
  pushMock.mockReset();
  localStorage.clear();
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: [] }),
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("T177 — CommandPalette Help entries", () => {
  it("opens on Ctrl+K and lists the help pages of the edition", async () => {
    render(<CommandPalette workspaceSlug="acme" />);

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });

    for (const title of EXPECTED_HELP_TITLES) {
      expect(await screen.findByText(title)).toBeInTheDocument();
    }
  });

  it.skipIf(!HAS_CLOUD_TREE)("filters help entries when typing 'help' and navigates via keyboard Enter", async () => {
    render(<CommandPalette workspaceSlug="acme" />);

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const input = await screen.findByRole("textbox");

    fireEvent.change(input, { target: { value: "contact" } });

    await waitFor(() => {
      expect(screen.getByText("Contact support")).toBeInTheDocument();
    });

    fireEvent.keyDown(input, { key: "Enter" });
    expect(pushMock).toHaveBeenCalledWith("/contact");
  });

  it.skipIf(!HAS_CLOUD_TREE)("navigates to a help page using ArrowDown and Enter", async () => {
    render(<CommandPalette workspaceSlug="acme" />);

    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = await screen.findByRole("textbox");

    fireEvent.change(input, { target: { value: "help" } });

    await waitFor(() => {
      expect(screen.getByText("Plans, prices and billing")).toBeInTheDocument();
    });

    // Index 0 is Getting started; ArrowDown twice selects Seats and invites
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(pushMock).toHaveBeenCalledWith("/docs/help/seats-and-invites");
  });
});

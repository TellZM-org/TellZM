/**
 * Spec 081 — the screens ask the server's question: may I change an item?
 * "workspace" reaches every item, "team" what a teammate made too, "own" only
 * what I made, "none" nothing; an unknown maker is left to the server.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { api } from "../../lib/api-client";
import { useMayChange } from "../useCapabilities";

vi.mock("../../lib/api-client", () => ({ api: { get: vi.fn() } }));

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

function serve(edit_forms: unknown) {
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === "/users/me") return { id: "me", email: "me@example.test", name: "Me" };
    return { capabilities: { edit_forms }, personalRole: null, teamRoles: [], teammateIds: ["mate"] };
  });
}

async function ask(maker: string | null | undefined): Promise<boolean> {
  const { result } = renderHook(() => ({ may: useMayChange("ws1", "edit_forms", maker), ready: true }), { wrapper: wrapper() });
  await waitFor(() => expect(vi.mocked(api.get).mock.calls.length).toBeGreaterThanOrEqual(2));
  await new Promise((r) => setTimeout(r, 0));
  return result.current.may;
}

beforeEach(() => vi.mocked(api.get).mockReset());

describe("useMayChange", () => {
  it("own: my own item yes, a colleague's no, an item without maker no", async () => {
    serve("own");
    expect(await ask("me")).toBe(true);
    expect(await ask("colleague")).toBe(false);
    expect(await ask(null)).toBe(false);
  });

  it("own with an unknown maker: left to the server", async () => {
    serve("own");
    expect(await ask(undefined)).toBe(true);
  });

  it("team: a teammate's item yes, somebody else's no", async () => {
    serve("team");
    expect(await ask("me")).toBe(true);
    expect(await ask("mate")).toBe(true);
    expect(await ask("colleague")).toBe(false);
    expect(await ask(null)).toBe(false);
  });

  it("workspace: yes; none: no", async () => {
    serve("workspace");
    expect(await ask("colleague")).toBe(true);
    serve("none");
    expect(await ask("me")).toBe(false);
  });
});

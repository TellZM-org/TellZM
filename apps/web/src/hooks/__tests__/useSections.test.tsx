/**
 * T046 (spec 080) — useSections reads a project's sections through React Query
 * and waits for a project id before it asks.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { api } from "../../lib/api-client";
import { useSections } from "../useSections";

vi.mock("../../lib/api-client", () => ({ api: { get: vi.fn() } }));

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

beforeEach(() => {
  vi.mocked(api.get).mockReset();
});

describe("useSections", () => {
  it("reads the project's sections from its sections route", async () => {
    vi.mocked(api.get).mockResolvedValue([{ id: "s1", name: "Backlog" }]);

    const { result } = renderHook(() => useSections("p1"), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(api.get).toHaveBeenCalledWith("/projects/p1/sections");
    expect(result.current.data).toEqual([{ id: "s1", name: "Backlog" }]);
  });

  it("asks for nothing until a project id is known", () => {
    renderHook(() => useSections(undefined), { wrapper: wrapper() });

    expect(api.get).not.toHaveBeenCalled();
  });
});

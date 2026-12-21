/**
 * T046 (spec 080, R14) — useProjectStatuses reads the statuses valid for a
 * project and waits for a project id before it asks.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { api } from "../../lib/api-client";
import { useProjectStatuses } from "../useProjectStatuses";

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

describe("useProjectStatuses", () => {
  it("reads the project's statuses from the statuses route", async () => {
    const rows = [
      { value: "todo", label: "To Do", standard: true, taskCount: 3 },
      { value: "blocked", label: "blocked", standard: false, taskCount: 1 },
    ];
    vi.mocked(api.get).mockResolvedValue(rows);

    const { result } = renderHook(() => useProjectStatuses("p1"), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(api.get).toHaveBeenCalledWith("/projects/p1/statuses");
    expect(result.current.data).toEqual(rows);
  });

  it("asks for nothing until a project id is known", () => {
    renderHook(() => useProjectStatuses(undefined), { wrapper: wrapper() });

    expect(api.get).not.toHaveBeenCalled();
  });
});

/**
 * T046 (spec 080) — useWebhookEndpoints reads the workspace's endpoints once and
 * filters them by direction on the client: "in" keeps the inbound ones, "out"
 * the outbound ones, and no direction keeps every endpoint.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { api } from "../../lib/api-client";
import { useWebhookEndpoints } from "../useWebhookEndpoints";

vi.mock("../../lib/api-client", () => ({ api: { get: vi.fn() } }));

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

const ENDPOINTS = [
  { id: "in1", name: "Intake", url: null, events: [], isInbound: true, isActive: true, requireSignature: true, createdAt: "2026-12-01T00:00:00.000Z" },
  { id: "out1", name: "Slack", url: "https://hooks.example.com/a", events: ["task.created"], isInbound: false, isActive: true, requireSignature: false, createdAt: "2026-12-02T00:00:00.000Z" },
  { id: "in2", name: "Forms", url: null, events: [], isInbound: true, isActive: false, requireSignature: true, createdAt: "2026-12-03T00:00:00.000Z" },
];

beforeEach(() => {
  vi.mocked(api.get).mockReset();
  vi.mocked(api.get).mockResolvedValue(ENDPOINTS);
});

describe("useWebhookEndpoints", () => {
  it("keeps only the inbound endpoints for direction 'in'", async () => {
    const { result } = renderHook(() => useWebhookEndpoints("ws1", "in"), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(api.get).toHaveBeenCalledWith("/workspaces/ws1/webhook-endpoints");
    // in2 is inactive: paused endpoints are not offered (review of d96a85dc).
    expect(result.current.data?.map((e) => e.id)).toEqual(["in1"]);
  });

  it("keeps only the outbound endpoints for direction 'out'", async () => {
    const { result } = renderHook(() => useWebhookEndpoints("ws1", "out"), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.map((e) => e.id)).toEqual(["out1"]);
  });

  it("returns every endpoint when no direction is given", async () => {
    const { result } = renderHook(() => useWebhookEndpoints("ws1"), { wrapper: wrapper() });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data?.map((e) => e.id)).toEqual(["in1", "out1"]);
  });

  it("asks for nothing until a workspace id is known", () => {
    renderHook(() => useWebhookEndpoints(undefined, "in"), { wrapper: wrapper() });

    expect(api.get).not.toHaveBeenCalled();
  });
});

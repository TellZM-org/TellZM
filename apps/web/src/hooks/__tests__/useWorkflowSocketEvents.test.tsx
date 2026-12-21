import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { qk } from "../../lib/queryKeys";
import { useWorkflowSocketEvents } from "../useWorkflowSocketEvents";

// Captures the handler the hook binds to each socket event, so a test can deliver an event directly.
const { handlers } = vi.hoisted(() => ({
  handlers: new Map<string, (data: Record<string, unknown>) => void>(),
}));

vi.mock("../../lib/socket", () => ({
  useSocketEvent: (event: string, handler: (data: Record<string, unknown>) => void) => {
    handlers.set(event, handler);
  },
}));

let client: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  handlers.clear();
  client = new QueryClient();
});

afterEach(() => {
  cleanup();
});

describe("useWorkflowSocketEvents (spec 080, T125)", () => {
  it("binds workflow:updated", () => {
    renderHook(() => useWorkflowSocketEvents(), { wrapper });
    expect(handlers.has("workflow:updated")).toBe(true);
  });

  it("invalidates the workflow's detail, the lists, the approval queue and the usage meters", () => {
    const spy = vi.spyOn(client, "invalidateQueries").mockResolvedValue(undefined);
    renderHook(() => useWorkflowSocketEvents(), { wrapper });

    handlers.get("workflow:updated")?.({ workflowId: "wf-1" });

    const keys = spy.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toContainEqual(qk.workflow("wf-1"));
    expect(keys).toContainEqual(["workflows"]);
    expect(keys).toContainEqual(["workflowApprovals"]);
    expect(keys).toContainEqual(["workflowUsage"]);
    expect(keys).toHaveLength(4);
  });

  it("ignores an event with no workflow id", () => {
    const spy = vi.spyOn(client, "invalidateQueries").mockResolvedValue(undefined);
    renderHook(() => useWorkflowSocketEvents(), { wrapper });

    handlers.get("workflow:updated")?.({});

    expect(spy).not.toHaveBeenCalled();
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ApiError, api } from "../../lib/api-client";
import { qk } from "../../lib/queryKeys";
import type { WorkflowDetailView } from "../useWorkflow";
import { useSetRuleActive, useUpdateWorkflow } from "../useWorkflowMutation";

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));

vi.mock("../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, patch: vi.fn(), get: vi.fn() } };
});

vi.mock("../../components/ui/Toast", () => ({ useToast: () => ({ toast }) }));

function detail(ruleActive: boolean): WorkflowDetailView {
  return {
    id: "wf-1",
    name: "Weekly",
    description: null,
    projectId: null,
    isActive: true,
    version: 3,
    owner: null,
    lastEditedBy: null,
    lastEditedAt: null,
    rules: [
      {
        id: "r1",
        needsConversion: false,
        trigger: { type: "task.created", config: {} },
        conditions: { match: "all", items: [] },
        steps: [],
        layout: {},
        isActive: ruleActive,
        runOnWorkflowChanges: false,
        pausedReason: null,
        consecutiveFailures: 0,
        nextRunAt: null,
        summary: "When a task is created",
      },
    ],
    waitingAddresses: [],
    approval: { state: "not_needed", elevatedSteps: [] },
    permissions: { canEdit: true, canDelete: true, canApprove: false, canChangeOwner: true },
  };
}

function ruleIsOn(client: QueryClient): boolean | undefined {
  const cached = client.getQueryData<WorkflowDetailView>(qk.workflow("wf-1"));
  return cached?.rules[0]?.isActive;
}

let client: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

/**
 * A reader of the workflow, mounted beside the mutation. It is what an invalidation refetches:
 * with nothing watching the query, a refetch would not happen at all. Never resolves, so a test
 * can see that the read was asked for without the cache changing under it.
 */
function useDetailReader() {
  return useQuery({
    queryKey: qk.workflow("wf-1"),
    queryFn: () => api.get<WorkflowDetailView>("/workflows/wf-1"),
    staleTime: Infinity,
  });
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  client.setQueryData(qk.workflow("wf-1"), detail(false));
  toast.mockReset();
  vi.mocked(api.patch).mockReset();
  vi.mocked(api.get).mockReset();
});

afterEach(() => {
  cleanup();
  client.clear();
});

describe("useSetRuleActive", () => {
  it("moves the switch at once, and puts it back with the message when the server refuses", async () => {
    let refuse: (reason: unknown) => void = () => {};
    vi.mocked(api.patch).mockReturnValue(
      new Promise((_resolve, reject) => {
        refuse = reject;
      }),
    );

    const { result } = renderHook(() => useSetRuleActive("wf-1", "ws-1"), { wrapper });
    act(() => {
      result.current.mutate({ ruleId: "r1", isActive: true });
    });

    // The optimistic move: on, before the server has answered.
    await waitFor(() => expect(ruleIsOn(client)).toBe(true));

    act(() => {
      refuse(new ApiError("PLAN_LIMIT_EXCEEDED", "Your plan allows no more rules on", 402));
    });

    // The rollback: back to off, and the refusal is said.
    await waitFor(() => expect(ruleIsOn(client)).toBe(false));
    expect(toast).toHaveBeenCalledWith("error", "Your plan allows no more rules on");
  });

  it("keeps the switch where the server put it when the server accepts", async () => {
    vi.mocked(api.patch).mockResolvedValue({ ruleId: "r1", isActive: true, pausedReason: null, version: 4 });

    const { result } = renderHook(() => useSetRuleActive("wf-1", "ws-1"), { wrapper });
    act(() => {
      result.current.mutate({ ruleId: "r1", isActive: true });
    });

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(ruleIsOn(client)).toBe(true);
    expect(client.getQueryData<WorkflowDetailView>(qk.workflow("wf-1"))?.version).toBe(4);
    expect(toast).not.toHaveBeenCalled();
  });

  it("does not write an answer two versions on (someone else saved too): it reads the workflow again", async () => {
    vi.mocked(api.get).mockReturnValue(new Promise<WorkflowDetailView>(() => {}));
    vi.mocked(api.patch).mockResolvedValue({ ruleId: "r1", isActive: true, pausedReason: null, version: 5 });

    const { result } = renderHook(
      () => ({ toggle: useSetRuleActive("wf-1", "ws-1"), reader: useDetailReader() }),
      { wrapper },
    );
    act(() => {
      result.current.toggle.mutate({ ruleId: "r1", isActive: true });
    });

    await waitFor(() => expect(result.current.toggle.isSuccess).toBe(true));
    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/workflows/wf-1"));
    // The cache keeps the version it had (3), so a draft based on 3 is not rebased onto 5.
    expect(client.getQueryData<WorkflowDetailView>(qk.workflow("wf-1"))?.version).toBe(3);
  });
});

describe("useUpdateWorkflow", () => {
  it("shows the header switch at once, and puts it back with the message when the server refuses (rollback)", async () => {
    let refuse: (reason: unknown) => void = () => {};
    vi.mocked(api.patch).mockReturnValue(
      new Promise((_resolve, reject) => {
        refuse = reject;
      }),
    );
    const isActive = (): boolean | undefined => client.getQueryData<WorkflowDetailView>(qk.workflow("wf-1"))?.isActive;

    // The fixture starts with the workflow on, so the switch under test turns it off.
    const { result } = renderHook(() => useUpdateWorkflow("wf-1", "ws-1"), { wrapper });
    act(() => {
      result.current.mutate({ isActive: false });
    });

    await waitFor(() => expect(isActive()).toBe(false));

    act(() => {
      refuse(new ApiError("PLAN_LIMIT_EXCEEDED", "Your plan does not allow this workflow on", 402));
    });

    await waitFor(() => expect(isActive()).toBe(true));
    expect(toast).toHaveBeenCalledWith("error", "Your plan does not allow this workflow on");
  });

  it("does not write an answer two versions on (someone else saved too): it reads the workflow again", async () => {
    vi.mocked(api.get).mockReturnValue(new Promise<WorkflowDetailView>(() => {}));
    vi.mocked(api.patch).mockResolvedValue({ ...detail(false), isActive: false, version: 5 });

    const { result } = renderHook(
      () => ({ update: useUpdateWorkflow("wf-1", "ws-1"), reader: useDetailReader() }),
      { wrapper },
    );
    act(() => {
      result.current.update.mutate({ isActive: false });
    });

    await waitFor(() => expect(result.current.update.isSuccess).toBe(true));
    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/workflows/wf-1"));
    expect(client.getQueryData<WorkflowDetailView>(qk.workflow("wf-1"))?.version).toBe(3);
  });
});

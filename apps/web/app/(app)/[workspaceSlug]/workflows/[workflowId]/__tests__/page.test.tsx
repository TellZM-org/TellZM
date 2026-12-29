/**
 * The workflow detail page (spec 080, T052, T048; delta 15a). The canvas is replaced by a stub that
 * shows the props it was given and makes the edits a test asks for, so these tests cover what the
 * page sends and how it reacts. The canvas itself is tested beside its own components.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError, api } from "../../../../../../src/lib/api-client";
import { qk } from "../../../../../../src/lib/queryKeys";
import { ask } from "../../../../../../src/lib/question";
import { ToastProvider } from "../../../../../../src/components/ui/Toast";
import type { WorkflowCanvasProps } from "../../../../../../src/components/workflows/canvas/WorkflowCanvas";
import type { EditableRuleView, ReadOnlyRuleView, WorkflowDetailView } from "../../../../../../src/hooks/useWorkflow";

vi.mock("../../../../../../src/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../../../src/lib/api-client")>();
  return {
    ...actual,
    api: { ...actual.api, get: vi.fn(), put: vi.fn(), patch: vi.fn(), post: vi.fn(), delete: vi.fn() },
  };
});

vi.mock("../../../../../../src/lib/question", () => ({ ask: vi.fn() }));

// The leave guard reads the router; outside the app router there is none to read.
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

vi.mock("../../../../../../src/hooks/useWorkspace", () => ({
  useWorkspaces: () => ({ data: [{ id: "ws-1", slug: "acme" }] }),
  // The summary names people through the member list (080 walk round 40b).
  useWorkspaceMembers: () => ({ data: [] }),
}));

vi.mock("../../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));

// The usage meter reads its own endpoint; this file's `api.get` answers every path with the workflow,
// so the meter is replaced here. Its own tests cover it.
vi.mock("../../../../../../src/components/workflows/WorkflowUsageMeter", () => ({ WorkflowUsageMeter: () => null }));

vi.mock("../../../../../../src/components/workflows/canvas/WorkflowCanvas", () => ({
  WorkflowCanvas: (props: WorkflowCanvasProps) => (
    <div>
      <div
        data-testid="canvas"
        data-readonly={String(props.readOnly === true)}
        data-model={JSON.stringify(props.model)}
        data-errors={JSON.stringify(props.serverErrors ?? {})}
        data-selected={JSON.stringify(props.selected ?? null)}
      />
      <button
        type="button"
        onClick={() =>
          props.onChange({ rules: props.model.rules.map((rule) => ({ ...rule, runOnWorkflowChanges: !rule.runOnWorkflowChanges })) })
        }
      >
        Toggle chaining
      </button>
      <button
        type="button"
        onClick={() =>
          props.onChange({
            rules: props.model.rules.map((rule) => ({ ...rule, trigger: { type: "page.published", config: {} } })),
          })
        }
      >
        Change trigger
      </button>
      <button
        type="button"
        onClick={() => props.onSelect?.({ kind: "trigger", ruleKey: props.model.rules[0]?.id ?? "" })}
      >
        Select rule
      </button>
    </div>
  ),
}));

import WorkflowDetailPage from "../page";
import { routeParams } from "../../../../../../src/__tests__/route-params";

const RULE: EditableRuleView = {
  id: "r1",
  needsConversion: false,
  trigger: { type: "task.created", config: {} },
  conditions: { match: "all", items: [] },
  steps: [{ id: "s1", kind: "action", type: "task.set_status", config: { status: "archived" }, stopOnError: true }],
  layout: {},
  isActive: false,
  runOnWorkflowChanges: false,
  pausedReason: null,
  consecutiveFailures: 0,
  nextRunAt: null,
  summary: "When a task is created",
};

const OLD: ReadOnlyRuleView = {
  id: "r9",
  needsConversion: true,
  isActive: false,
  pausedReason: null,
  consecutiveFailures: 0,
  nextRunAt: null,
  summary: "Saved before the workflow rebuild. Read-only until it is converted.",
};

function detailOf(overrides: Partial<WorkflowDetailView> = {}): WorkflowDetailView {
  return {
    id: "wf-1",
    name: "Weekly",
    description: null,
    projectId: null,
    isActive: false,
    version: 3,
    owner: null,
    lastEditedBy: null,
    lastEditedAt: null,
    rules: [RULE],
    waitingAddresses: [],
    approval: { state: "not_needed", elevatedSteps: [] },
    permissions: { canEdit: true, canDelete: true, canApprove: false, canChangeOwner: true },
    ...overrides,
  };
}

type ModelView = {
  rules: { id: string; isActive: boolean; runOnWorkflowChanges: boolean; trigger: { type: string }; conditions: { items: unknown[] } }[];
};

function clientFor(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
}

function renderPage(client: QueryClient) {
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <WorkflowDetailPage params={routeParams({ workspaceSlug: "acme", workflowId: "wf-1" })} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

function canvasAttr(name: string): string {
  return screen.getByTestId("canvas").getAttribute(name) ?? "";
}

function canvasModel(): ModelView {
  const parsed: ModelView = JSON.parse(canvasAttr("data-model"));
  return parsed;
}

/** Makes an edit on the canvas stub, so the page holds an unsaved draft. */
async function toggleChaining() {
  fireEvent.click(await screen.findByRole("button", { name: "Toggle chaining" }));
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
}

beforeEach(() => {
  vi.mocked(api.get).mockReset();
  vi.mocked(api.put).mockReset();
  vi.mocked(api.patch).mockReset();
  vi.mocked(ask).mockReset();
});

afterEach(cleanup);

describe("saving the workflow", () => {
  it("sends the whole definition with the version the draft was made from", async () => {
    vi.mocked(api.get).mockResolvedValue(detailOf());
    vi.mocked(api.put).mockResolvedValue(detailOf({ version: 4 }));
    renderPage(clientFor());

    await toggleChaining();
    fireEvent.click(saveButton());

    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    const call = vi.mocked(api.put).mock.calls[0];
    expect(call?.[0]).toBe("/workflows/wf-1/definition");
    expect(call?.[1]).toMatchObject({ version: 3, name: "Weekly", rules: [{ id: "r1", runOnWorkflowChanges: true }] });
    // The server's status fields are not sent back.
    expect(JSON.stringify(call?.[1])).not.toContain("pausedReason");
  });

  it("keeps a 'changed elsewhere' banner after a 409 until the person reloads, and holds Save off meanwhile", async () => {
    vi.mocked(api.get).mockResolvedValue(detailOf({ version: 4 }));
    vi.mocked(api.put).mockRejectedValue(new ApiError("WORKFLOW_VERSION_CONFLICT", "stale version", 409, { currentVersion: 4 }));
    renderPage(clientFor());

    await toggleChaining();
    fireEvent.click(saveButton());

    expect(await screen.findByText(/changed elsewhere \(now version 4\)/)).toBeTruthy();
    expect(saveButton().hasAttribute("disabled")).toBe(true);

    // The refetch that the conflict started does not clear the banner: only a reload does.
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
    expect(screen.getByText(/changed elsewhere \(now version 4\)/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Reload latest" }));
    await waitFor(() => expect(screen.queryByText(/\(now version 4\)/)).toBeNull());
  });

  it("puts a refused status on the named step's field and selects that step (T048)", async () => {
    vi.mocked(api.get).mockResolvedValue(detailOf());
    vi.mocked(api.put).mockRejectedValue(
      new ApiError("VALIDATION_ERROR", "A step's value is refused", 400, {
        ruleIndex: 0,
        stepId: "s1",
        field: "status",
        problem: "not a status of this project",
      }),
    );
    renderPage(clientFor());

    await toggleChaining();
    fireEvent.click(saveButton());

    await waitFor(() => expect(canvasAttr("data-errors")).toContain("step:r1:s1#status"));
    expect(JSON.parse(canvasAttr("data-errors"))).toEqual({ "step:r1:s1#status": "not a status of this project" });
    expect(JSON.parse(canvasAttr("data-selected"))).toEqual({ kind: "step", ruleKey: "r1", stepId: "s1" });
    expect(screen.getByText("A step's value is refused")).toBeTruthy();
  });

  it("keeps edits made while a save is in flight as a draft, on the saved version, with the new rule id", async () => {
    vi.mocked(api.get).mockResolvedValue(detailOf());
    let resolveSave: (value: WorkflowDetailView) => void = () => {};
    vi.mocked(api.put).mockImplementation(
      () => new Promise<WorkflowDetailView>((resolve) => {
        resolveSave = resolve;
      }),
    );
    renderPage(clientFor());

    await toggleChaining();
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    // Turned back off while the save is out.
    fireEvent.click(screen.getByRole("button", { name: "Toggle chaining" }));
    expect(canvasModel().rules[0]?.runOnWorkflowChanges).toBe(false);

    await act(async () => {
      resolveSave(detailOf({ version: 4, rules: [{ ...RULE, id: "srv-r1" }] }));
    });

    await waitFor(() => expect(canvasModel().rules[0]?.id).toBe("srv-r1"));
    expect(canvasModel().rules[0]?.runOnWorkflowChanges).toBe(false);
    expect(screen.queryByText(/changed elsewhere/)).toBeNull();

    fireEvent.click(saveButton());
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(2));
    expect(vi.mocked(api.put).mock.calls[1]?.[1]).toMatchObject({
      version: 4,
      rules: [{ id: "srv-r1", runOnWorkflowChanges: false }],
    });
  });

  it("keeps the selection on the same rule when the server stores it under another id", async () => {
    vi.mocked(api.get).mockResolvedValue(detailOf());
    vi.mocked(api.put).mockResolvedValue(detailOf({ version: 4, rules: [{ ...RULE, id: "srv-r1" }] }));
    renderPage(clientFor());

    fireEvent.click(await screen.findByRole("button", { name: "Select rule" }));
    await toggleChaining();
    fireEvent.click(saveButton());

    await waitFor(() => expect(JSON.parse(canvasAttr("data-selected")).ruleKey).toBe("srv-r1"));
  });

  it("holds Save off, with the banner's explanation, while a rule waits to be converted", async () => {
    vi.mocked(api.get).mockResolvedValue(detailOf({ rules: [RULE, OLD] }));
    renderPage(clientFor());

    await toggleChaining();

    expect(saveButton().hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/Some rules were saved before the workflow rebuild/)).toBeTruthy();
  });
});

describe("the draft and the server", () => {
  it("keeps unsaved edits when the workflow is refetched in the background", async () => {
    vi.mocked(api.get).mockResolvedValue(detailOf());
    const client = clientFor();
    renderPage(client);

    await toggleChaining();
    expect(canvasModel().rules[0]?.runOnWorkflowChanges).toBe(true);

    vi.mocked(api.get).mockResolvedValue(detailOf({ name: "Renamed elsewhere" }));
    await act(async () => {
      await client.refetchQueries({ queryKey: qk.workflow("wf-1") });
    });

    expect(canvasModel().rules[0]?.runOnWorkflowChanges).toBe(true);
    expect(screen.queryByText(/changed elsewhere\. Reloading discards/)).toBeNull();
  });

  it("warns when a newer version arrives while there are unsaved edits", async () => {
    vi.mocked(api.get).mockResolvedValue(detailOf());
    const client = clientFor();
    renderPage(client);

    await toggleChaining();
    vi.mocked(api.get).mockResolvedValue(detailOf({ version: 4 }));
    await act(async () => {
      await client.refetchQueries({ queryKey: qk.workflow("wf-1") });
    });

    expect(await screen.findByText("This workflow changed elsewhere. Reloading discards your unsaved edits.")).toBeTruthy();
  });

  it("does not warn when the person's own header switch is the only change since the draft (the version moved by one)", async () => {
    vi.mocked(api.get).mockResolvedValue(detailOf());
    vi.mocked(api.patch).mockResolvedValue(detailOf({ isActive: true, version: 4 }));
    vi.mocked(api.put).mockResolvedValue(detailOf({ version: 5 }));
    renderPage(clientFor());

    await toggleChaining();
    fireEvent.click(screen.getByRole("switch", { name: "Workflow on" }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith("/workflows/wf-1", { isActive: true }));

    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(saveButton());
    await waitFor(() => expect(api.put).toHaveBeenCalledTimes(1));
    expect(vi.mocked(api.put).mock.calls[0]?.[1]).toMatchObject({ version: 4, rules: [{ runOnWorkflowChanges: true }] });
  });

  it("warns when the header switch moved the version by more than the switch (someone else changed it too)", async () => {
    // The page loads version 3. The switch's answer is two versions on, so the workflow is read again,
    // and that read says version 5.
    vi.mocked(api.get).mockResolvedValueOnce(detailOf()).mockResolvedValue(detailOf({ isActive: true, version: 5 }));
    vi.mocked(api.patch).mockResolvedValue(detailOf({ isActive: true, version: 5 }));
    renderPage(clientFor());

    await toggleChaining();
    fireEvent.click(screen.getByRole("switch", { name: "Workflow on" }));

    expect(await screen.findByText(/changed elsewhere\. Reloading discards/)).toBeTruthy();
  });

  it("applies the person's own rule switch to the draft, and rebases it, when nothing else changed", async () => {
    vi.mocked(api.get).mockResolvedValue(detailOf());
    vi.mocked(api.patch).mockResolvedValue({ ruleId: "r1", isActive: true, pausedReason: null, version: 4 });
    renderPage(clientFor());

    await toggleChaining();
    fireEvent.click(screen.getByRole("tab", { name: "Summary" }));
    fireEvent.click(screen.getByRole("switch", { name: "Rule 1 on" }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledWith("/workflows/wf-1/rules/r1/state", { isActive: true }));

    // Read the canvas only once the answer has landed: the rebase happens when it does.
    fireEvent.click(screen.getByRole("tab", { name: "Canvas" }));
    await waitFor(() => expect(canvasModel().rules[0]?.isActive).toBe(true));
    expect(canvasModel().rules[0]?.runOnWorkflowChanges).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

describe("a trigger change that leaves conditions behind", () => {
  const WITH_CONDITION = detailOf({
    rules: [{ ...RULE, conditions: { match: "all", items: [{ id: "c1", field: "task.status", op: "equals", value: "done" }] } }],
  });

  it("removes the conditions the new trigger does not offer when the person says so", async () => {
    vi.mocked(api.get).mockResolvedValue(WITH_CONDITION);
    vi.mocked(ask).mockResolvedValue(true);
    renderPage(clientFor());

    fireEvent.click(await screen.findByRole("button", { name: "Change trigger" }));

    await waitFor(() => expect(canvasModel().rules[0]?.trigger.type).toBe("page.published"));
    expect(canvasModel().rules[0]?.conditions.items).toEqual([]);
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ title: "Remove conditions that do not fit?" }));
  });

  it("keeps the conditions when the person keeps them", async () => {
    vi.mocked(api.get).mockResolvedValue(WITH_CONDITION);
    vi.mocked(ask).mockResolvedValue(false);
    renderPage(clientFor());

    fireEvent.click(await screen.findByRole("button", { name: "Change trigger" }));

    await waitFor(() => expect(canvasModel().rules[0]?.trigger.type).toBe("page.published"));
    expect(canvasModel().rules[0]?.conditions.items).toHaveLength(1);
  });
});

describe("the page's states", () => {
  it("says the workflow is not found, with a way back, when the server has no such workflow", async () => {
    vi.mocked(api.get).mockRejectedValue(new ApiError("NOT_FOUND", "Workflow not found", 404));
    renderPage(clientFor());

    expect(await screen.findByText("Workflow not found")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to workflows" }).getAttribute("href")).toBe("/acme/workflows");
  });

  it("shows the canvas read-only, with Save off, when the person cannot edit", async () => {
    vi.mocked(api.get).mockResolvedValue(
      detailOf({ permissions: { canEdit: false, canDelete: false, canApprove: false, canChangeOwner: false } }),
    );
    renderPage(clientFor());

    await screen.findByTestId("canvas");
    expect(canvasAttr("data-readonly")).toBe("true");
    expect(saveButton().hasAttribute("disabled")).toBe(true);
  });
});

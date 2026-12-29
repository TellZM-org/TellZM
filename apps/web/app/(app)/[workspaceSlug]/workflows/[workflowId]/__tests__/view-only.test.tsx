/**
 * W13 (spec 080 quickstart): a view-only member opens a workflow and sees no edit control (T112).
 * Every control is driven by `WorkflowDetail.permissions`, so the test sets the permissions and
 * checks the page. A positive control with edit rights makes sure the negative checks can fail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../../../../../../src/lib/api-client";
import { ToastProvider } from "../../../../../../src/components/ui/Toast";
import type { WorkflowCanvasProps } from "../../../../../../src/components/workflows/canvas/WorkflowCanvas";
import type { EditableRuleView, WorkflowDetailView } from "../../../../../../src/hooks/useWorkflow";

vi.mock("../../../../../../src/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../../../src/lib/api-client")>();
  return {
    ...actual,
    api: { ...actual.api, get: vi.fn(), put: vi.fn(), patch: vi.fn(), post: vi.fn(), delete: vi.fn() },
  };
});

vi.mock("../../../../../../src/lib/question", () => ({ ask: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

vi.mock("../../../../../../src/hooks/useWorkspace", () => ({
  useWorkspaces: () => ({ data: [{ id: "ws-1", slug: "acme" }] }),
}));

vi.mock("../../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));

vi.mock("../../../../../../src/components/workflows/WorkflowUsageMeter", () => ({ WorkflowUsageMeter: () => null }));

// The canvas is replaced by a stub that reports whether it was drawn read-only.
vi.mock("../../../../../../src/components/workflows/canvas/WorkflowCanvas", () => ({
  WorkflowCanvas: (props: WorkflowCanvasProps) => <div data-testid="canvas" data-readonly={String(props.readOnly === true)} />,
}));

import WorkflowDetailPage from "../page";
import { routeParams } from "../../../../../../src/__tests__/route-params";

const RULE: EditableRuleView = {
  id: "r1",
  needsConversion: false,
  trigger: { type: "task.created", config: {} },
  conditions: { match: "all", items: [] },
  steps: [],
  layout: {},
  isActive: true,
  runOnWorkflowChanges: false,
  pausedReason: null,
  consecutiveFailures: 0,
  nextRunAt: null,
  summary: "When a task is created",
};

function detailWith(permissions: WorkflowDetailView["permissions"]): WorkflowDetailView {
  return {
    id: "wf-1",
    name: "Weekly",
    description: null,
    projectId: null,
    isActive: true,
    version: 3,
    owner: { id: "u-2", name: "Ana" },
    lastEditedBy: { id: "u-2", name: "Ana" },
    lastEditedAt: "2026-12-01T10:00:00.000Z",
    rules: [RULE],
    waitingAddresses: [],
    approval: { state: "not_needed", elevatedSteps: [] },
    permissions,
  };
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <WorkflowDetailPage params={routeParams({ workspaceSlug: "acme", workflowId: "wf-1" })} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(api.get).mockReset();
});

afterEach(cleanup);

describe("a view-only member opening a workflow (W13)", () => {
  it("sees the canvas read-only and no edit, delete, duplicate or test control", async () => {
    vi.mocked(api.get).mockResolvedValue(
      detailWith({ canEdit: false, canDelete: false, canApprove: false, canChangeOwner: false }),
    );
    renderPage();

    expect((await screen.findByTestId("canvas")).getAttribute("data-readonly")).toBe("true");
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("switch", { name: "Workflow on" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Duplicate" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Test" })).toBeNull();
    expect(screen.getByText("You can view this workflow but not change it.")).toBeTruthy();
    // Who last edited it is still shown to a viewer.
    expect(screen.getByText(/Last edited by Ana,/)).toBeTruthy();
  });

  it("shows the edit, duplicate and delete controls to a person who may do them (positive control)", async () => {
    vi.mocked(api.get).mockResolvedValue(
      detailWith({ canEdit: true, canDelete: true, canApprove: false, canChangeOwner: true }),
    );
    renderPage();

    expect((await screen.findByTestId("canvas")).getAttribute("data-readonly")).toBe("false");
    expect(screen.getByRole("button", { name: "Duplicate" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Test" })).toBeTruthy();
    expect((screen.getByRole("switch", { name: "Workflow on" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

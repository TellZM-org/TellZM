import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError, api } from "../../../../lib/api-client";
import { ask } from "../../../../lib/question";
import type { RunDetailView } from "../../../../hooks/useWorkflowRuns";
import { RunDetail } from "../RunDetail";

vi.mock("../../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: vi.fn(), post: vi.fn() } };
});

vi.mock("../../../../lib/question", () => ({ ask: vi.fn() }));

// No company prefix: the item links are the legacy /<workspace>/... addresses.
vi.mock("../../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));

function detail(overrides: Partial<RunDetailView> = {}): RunDetailView {
  return {
    id: "run-1",
    ruleId: "r1",
    ruleSummary: "When a task is created, set it to Done",
    status: "PARTIAL",
    reason: null,
    eventType: "task.created",
    item: { kind: "task", id: "t1", title: "Write report", projectId: "p1", projectSlug: "ops" },
    actor: { id: "u1", name: "Dana" },
    startedAt: "2026-12-16T10:00:00.000Z",
    durationMs: 1500,
    conditionResults: [
      { field: "status", fieldLabel: "Status", op: "is", expected: "Done", actual: "Open", passed: false },
      { field: "priority", fieldLabel: "Priority", op: "is", expected: "High", actual: "High", passed: true },
    ],
    steps: [
      {
        stepId: "s1",
        type: "task.set_status",
        label: "Set status",
        status: "failed",
        plainReason: "required checklist items are not done",
        details: null,
        attempt: 2,
        startedAt: "2026-12-16T10:00:01.000Z",
        finishedAt: "2026-12-16T10:00:02.000Z",
      },
    ],
    definitionHash: "h1",
    ...overrides,
  };
}

function renderDetail(run: RunDetailView, canCancel = true) {
  vi.mocked(api.get).mockResolvedValue(run);
  const onClose = vi.fn();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RunDetail workflowId="wf-1" workspaceSlug="acme" runId="run-1" canCancel={canCancel} onClose={onClose} />
    </QueryClientProvider>,
  );
  return { onClose, client };
}

beforeEach(() => {
  vi.mocked(api.get).mockReset();
  vi.mocked(api.post).mockReset();
  vi.mocked(ask).mockReset();
});

afterEach(cleanup);

describe("the run's conditions and steps", () => {
  it("shows each condition with its expected and actual value, and whether it passed", async () => {
    renderDetail(detail());

    expect(await screen.findByText("Status is Done")).toBeDefined();
    expect(screen.getByText("Actual: Open · Did not pass")).toBeDefined();
    expect(screen.getByText("Priority is High")).toBeDefined();
    expect(screen.getByText("Actual: High · Passed")).toBeDefined();
  });

  it("shows each step with its status, its plain reason and the attempt", async () => {
    renderDetail(detail());

    expect(await screen.findByText("Set status")).toBeDefined();
    expect(screen.getByText("required checklist items are not done")).toBeDefined();
    expect(screen.getByText("Attempt 2")).toBeDefined();
    expect(screen.getByText("Failed")).toBeDefined();
  });

  it("names who caused it", async () => {
    renderDetail(detail());

    expect(await screen.findByText("Dana")).toBeDefined();
  });

  it("names the trigger as unknown for an old run that did not record it", async () => {
    renderDetail(detail({ eventType: null }));

    expect(await screen.findByText("Unknown trigger")).toBeDefined();
  });

  it("says when the rule has no conditions", async () => {
    renderDetail(detail({ conditionResults: [] }));

    expect(await screen.findByText("This rule has no conditions.")).toBeDefined();
  });
});

describe("why a run ended", () => {
  it("shows the reason near the status, as plain text", async () => {
    renderDetail(detail({ status: "CANCELLED", reason: "Cancelled by Dana", steps: [] }));

    expect(await screen.findByText("Cancelled by Dana")).toBeDefined();
    expect(screen.queryByText(/^Error:/)).toBeNull();
  });

  it("shows no reason line when the run has none", async () => {
    renderDetail(detail({ reason: null }));
    await screen.findByText("Set status");

    expect(screen.queryByText("Cancelled by Dana")).toBeNull();
  });
});

describe("an item the reader cannot open", () => {
  const closed = { kind: "task", closed: true, id: null, title: null, projectId: null, projectSlug: null } as const;

  it("shows the run and its steps, and says why the rest is missing", async () => {
    renderDetail(detail({ item: closed, conditionResults: [] }));

    expect(await screen.findByText("An item you cannot open")).toBeDefined();
    expect(screen.getByText(/its conditions and the details of its steps are not shown/)).toBeDefined();
    expect(screen.queryByText("This rule has no conditions.")).toBeNull();
    expect(screen.getByText("Set status")).toBeDefined();
  });

  it("a run skipped for its owner shows the reason, and no list of conditions", async () => {
    renderDetail(detail({ status: "SKIPPED", reason: "The workflow's owner cannot open this project", conditionResults: [], steps: [] }));

    expect(await screen.findByText("Skipped")).toBeDefined();
    expect(screen.getByText("The workflow's owner cannot open this project")).toBeDefined();
    expect(screen.queryByText("This rule has no conditions.")).toBeNull();
  });
});

describe("the item link", () => {
  it("links a task to its board in its project", async () => {
    renderDetail(detail());

    const link = await screen.findByRole("link", { name: "Write report" });
    expect(link.getAttribute("href")).toBe("/acme/tasks/t1");
  });

  it("says the item no longer exists when its title is gone, with no link", async () => {
    renderDetail(detail({ item: { kind: "task", id: "t1", title: null, projectId: "p1", projectSlug: "ops" } }));

    expect(await screen.findByText("Item no longer exists")).toBeDefined();
    expect(screen.queryByRole("link", { name: "Item no longer exists" })).toBeNull();
  });

  it("names an item that is closed to the reader without a link", async () => {
    renderDetail(detail({ item: { kind: "task", closed: true, id: null, title: null, projectId: null, projectSlug: null } }));

    expect(await screen.findByText("An item you cannot open")).toBeDefined();
    expect(screen.queryByRole("link", { name: "An item you cannot open" })).toBeNull();
  });

  it("shows other kinds by title only, with no link", async () => {
    renderDetail(detail({ item: { kind: "page", id: "pg1", title: "Launch notes", projectId: null, projectSlug: null } }));

    expect(await screen.findByText("Launch notes")).toBeDefined();
    expect(screen.queryByRole("link", { name: "Launch notes" })).toBeNull();
  });
});

describe("cancelling a waiting run", () => {
  it("offers cancel only for a waiting run", async () => {
    renderDetail(detail({ status: "SUCCESS" }));
    await screen.findByText("Set status");

    expect(screen.queryByRole("button", { name: "Cancel run" })).toBeNull();
  });

  it("offers cancel for a waiting run when the person can edit", async () => {
    renderDetail(detail({ status: "WAITING", steps: [], resumeAt: "2026-12-17T10:00:00.000Z" }));

    expect(await screen.findByRole("button", { name: "Cancel run" })).toBeDefined();
  });

  it("does not offer cancel to someone who cannot edit the workflow", async () => {
    renderDetail(detail({ status: "WAITING", steps: [] }), false);
    await screen.findByText("No step ran.");

    expect(screen.queryByRole("button", { name: "Cancel run" })).toBeNull();
  });

  it("cancels only after the person confirms", async () => {
    vi.mocked(ask).mockResolvedValue(true);
    vi.mocked(api.post).mockResolvedValue({});
    renderDetail(detail({ status: "WAITING", steps: [] }));

    fireEvent.click(await screen.findByRole("button", { name: "Cancel run" }));

    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/workflows/wf-1/runs/run-1/cancel"));
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ tone: "danger" }));
  });

  it("refreshes the workflow so the rule's last run is current after a cancel", async () => {
    vi.mocked(ask).mockResolvedValue(true);
    vi.mocked(api.post).mockResolvedValue({});
    const { client } = renderDetail(detail({ status: "WAITING", steps: [] }));
    const invalidate = vi.spyOn(client, "invalidateQueries");

    fireEvent.click(await screen.findByRole("button", { name: "Cancel run" }));

    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["workflow", "wf-1"] }));
  });

  it("does not cancel when the person keeps the run waiting", async () => {
    vi.mocked(ask).mockResolvedValue(false);
    renderDetail(detail({ status: "WAITING", steps: [] }));

    fireEvent.click(await screen.findByRole("button", { name: "Cancel run" }));

    await waitFor(() => expect(ask).toHaveBeenCalledTimes(1));
    expect(api.post).not.toHaveBeenCalled();
  });

  it("shows the refusal when the run is no longer waiting (409)", async () => {
    vi.mocked(ask).mockResolvedValue(true);
    vi.mocked(api.post).mockRejectedValue(new ApiError("RUN_NOT_WAITING", "Run is not waiting", 409));
    renderDetail(detail({ status: "WAITING", steps: [] }));

    fireEvent.click(await screen.findByRole("button", { name: "Cancel run" }));

    expect(await screen.findByText("This run is no longer waiting, so it cannot be cancelled.")).toBeDefined();
  });
});

describe("a run started by another workflow", () => {
  it("says which workflow's change started it, and links to that workflow", async () => {
    renderDetail(detail({ causedByWorkflow: { id: "wf-2", name: "Nightly sweep" } }));

    expect(await screen.findByText("Started by a change from workflow", { exact: false })).toBeDefined();
    const link = screen.getByRole("link", { name: "Nightly sweep" });
    expect(link.getAttribute("href")).toBe("/acme/workflows/wf-2");
  });

  it("shows no such line for a run started by a person or the system", async () => {
    renderDetail(detail());
    await screen.findByText("Set status");

    expect(screen.queryByText("Started by a change from workflow", { exact: false })).toBeNull();
  });
});

describe("a chained start that did not happen", () => {
  /** The one step of these runs, with its chain notes. */
  function stepWith(chainStopped: { workflowName: string; reason: "depth" | "loop" }[]) {
    return [
      {
        stepId: "s1",
        type: "task.set_status",
        label: "Set status",
        status: "succeeded" as const,
        plainReason: null,
        details: null,
        attempt: 1,
        startedAt: "2026-12-16T10:00:01.000Z",
        finishedAt: "2026-12-16T10:00:02.000Z",
        chainStopped,
      },
    ];
  }

  it("says the chain ran five workflows in a row, when it hit the depth limit", async () => {
    renderDetail(detail({ steps: stepWith([{ workflowName: "Tidy up", reason: "depth" }]) }));

    expect(await screen.findByText("Tidy up was not started: 5 workflows already ran in a row")).toBeDefined();
  });

  it("says the workflow would have started itself again, when it is a loop", async () => {
    renderDetail(detail({ steps: stepWith([{ workflowName: "Tidy up", reason: "loop" }]) }));

    expect(await screen.findByText("Tidy up was not started: it would start itself again")).toBeDefined();
  });

  it("shows one line per refused start under the step", async () => {
    renderDetail(
      detail({
        steps: stepWith([
          { workflowName: "Tidy up", reason: "depth" },
          { workflowName: "Archive", reason: "loop" },
        ]),
      }),
    );

    expect(await screen.findByText("Tidy up was not started: 5 workflows already ran in a row")).toBeDefined();
    expect(screen.getByText("Archive was not started: it would start itself again")).toBeDefined();
  });

  it("shows nothing extra for a step with no refused start", async () => {
    renderDetail(detail());
    await screen.findByText("Set status");

    expect(screen.queryByText(/was not started/)).toBeNull();
  });
});

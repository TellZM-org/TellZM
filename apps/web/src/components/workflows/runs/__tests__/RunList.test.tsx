import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../../../../lib/api-client";
import type { RunListItem } from "../../../../hooks/useWorkflowRuns";
import { RunList, type RunListProps } from "../RunList";

vi.mock("../../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, getWithMeta: vi.fn(), get: vi.fn(), post: vi.fn() } };
});

// No company prefix: the item links are the legacy /<workspace>/... addresses.
vi.mock("../../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));

const RULES = [{ id: "r1", summary: "When a task is created" }];

function run(overrides: Partial<RunListItem> = {}): RunListItem {
  return {
    id: "run-1",
    ruleId: "r1",
    ruleSummary: "When a task is created",
    status: "SUCCESS",
    reason: null,
    eventType: "task.created",
    item: { kind: "task", id: "t1", title: "Write report", projectId: "p1", projectSlug: "ops" },
    actor: { id: "u1", name: "Dana" },
    startedAt: "2026-12-16T10:00:00.000Z",
    durationMs: 120,
    ...overrides,
  };
}

/** One page of the `getWithMeta` answer: the rows and the paging meta. */
function pageOf(items: RunListItem[], total = items.length) {
  return { data: items, meta: { page: 1, pageSize: 25, total } };
}

function renderList(overrides: Partial<RunListProps> = {}) {
  const props: RunListProps = {
    workflowId: "wf-1",
    workspaceSlug: "acme",
    rules: RULES,
    initialRuleId: null,
    initialStatuses: [],
    selectedRunId: null,
    onSelectRun: vi.fn(),
    ...overrides,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <RunList {...props} />
    </QueryClientProvider>,
  );
  return props;
}

beforeEach(() => {
  vi.mocked(api.getWithMeta).mockReset();
});

afterEach(cleanup);

describe("the run list's requests", () => {
  it("starts from the rule and outcome the URL names", async () => {
    vi.mocked(api.getWithMeta).mockResolvedValue(pageOf([run()]));
    renderList({ initialRuleId: "r1", initialStatuses: ["FAILED"] });

    await waitFor(() => expect(api.getWithMeta).toHaveBeenCalled());
    expect(api.getWithMeta).toHaveBeenLastCalledWith("/workflows/wf-1/runs?ruleId=r1&status=FAILED&page=1&pageSize=25");
  });

  it("sends the chosen outcome, and goes back to page one", async () => {
    vi.mocked(api.getWithMeta).mockResolvedValue(pageOf([run()]));
    renderList();
    await screen.findByText("Ran");

    fireEvent.click(screen.getByRole("combobox", { name: "Outcome" }));
    fireEvent.click(screen.getByRole("option", { name: "Failed" }));

    await waitFor(() =>
      expect(api.getWithMeta).toHaveBeenLastCalledWith("/workflows/wf-1/runs?status=FAILED&page=1&pageSize=25"),
    );
  });

  it("sends the date range as the start and end of the chosen local days", async () => {
    vi.mocked(api.getWithMeta).mockResolvedValue(pageOf([run()]));
    renderList();
    await screen.findByText("Ran");

    fireEvent.change(screen.getByLabelText("From"), { target: { value: "2026-12-01" } });
    fireEvent.change(screen.getByLabelText("To"), { target: { value: "2026-12-31" } });

    // The day's first and last instants in the viewer's own time zone, as full ISO strings.
    const from = encodeURIComponent(new Date(2026, 11, 1, 0, 0, 0, 0).toISOString());
    const to = encodeURIComponent(new Date(2026, 11, 31, 23, 59, 59, 999).toISOString());
    await waitFor(() =>
      expect(api.getWithMeta).toHaveBeenLastCalledWith(`/workflows/wf-1/runs?from=${from}&to=${to}&page=1&pageSize=25`),
    );
  });

  it("pages forward and back, keeping the filters", async () => {
    vi.mocked(api.getWithMeta).mockResolvedValue(pageOf([run()], 60));
    renderList({ initialRuleId: "r1" });
    await screen.findByText("Page 1 of 3 (60 runs)");

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(api.getWithMeta).toHaveBeenLastCalledWith("/workflows/wf-1/runs?ruleId=r1&page=2&pageSize=25"),
    );
    await screen.findByText("Page 2 of 3 (60 runs)");

    fireEvent.click(screen.getByRole("button", { name: "Previous" }));
    await waitFor(() =>
      expect(api.getWithMeta).toHaveBeenLastCalledWith("/workflows/wf-1/runs?ruleId=r1&page=1&pageSize=25"),
    );
  });
});

describe("the run rows", () => {
  it("shows each outcome in plain words", async () => {
    vi.mocked(api.getWithMeta).mockResolvedValue(
      pageOf([
        run({ id: "a", status: "SUCCESS" }),
        run({ id: "b", status: "FAILED" }),
        run({ id: "c", status: "NOT_MATCHED" }),
        run({ id: "d", status: "WAITING", durationMs: null }),
      ]),
    );
    renderList();

    await screen.findByText("Ran");
    expect(screen.getByText("Failed")).toBeDefined();
    expect(screen.getByText("Did not match")).toBeDefined();
    expect(screen.getByText("Waiting")).toBeDefined();
  });

  it("shows a run that is still in progress as Running", async () => {
    vi.mocked(api.getWithMeta).mockResolvedValue(pageOf([run({ id: "a", status: "RUNNING", durationMs: null })]));
    renderList();

    expect(await screen.findByText("Running")).toBeDefined();
  });

  it("links the item and names who or what caused the run", async () => {
    vi.mocked(api.getWithMeta).mockResolvedValue(
      pageOf([
        run({ id: "a", actor: { id: "u1", name: "Dana" } }),
        run({ id: "b", actor: null, causedByWorkflow: { id: "wf-2", name: "Onboarding" } }),
        run({ id: "c", actor: null, item: { kind: "none", id: null, title: null, projectId: null, projectSlug: null } }),
      ]),
    );
    renderList();

    const links = await screen.findAllByRole("link", { name: "Write report" });
    expect(links[0]?.getAttribute("href")).toBe("/acme/projects/ops/board?task=t1");
    expect(screen.getByText("Dana")).toBeDefined();
    expect(screen.getByText("Workflow Onboarding")).toBeDefined();
    expect(screen.getByText("System")).toBeDefined();
  });

  it("says an item that no longer exists by that, with no link", async () => {
    vi.mocked(api.getWithMeta).mockResolvedValue(
      pageOf([run({ id: "gone", item: { kind: "task", id: "t9", title: null, projectId: "p1", projectSlug: "ops" } })]),
    );
    renderList();

    expect(await screen.findByText("Item no longer exists")).toBeDefined();
    expect(screen.queryByRole("link", { name: "Item no longer exists" })).toBeNull();
  });

  it("opens a run's details from its button", async () => {
    vi.mocked(api.getWithMeta).mockResolvedValue(pageOf([run({ id: "run-9" })]));
    const props = renderList();

    fireEvent.click(await screen.findByRole("button", { name: /Show run from/ }));

    expect(props.onSelectRun).toHaveBeenCalledWith("run-9");
  });

  it("says so when no run matches", async () => {
    vi.mocked(api.getWithMeta).mockResolvedValue(pageOf([], 0));
    renderList();

    expect(await screen.findByText("No runs match these filters.")).toBeDefined();
  });

  it("offers a retry when the runs cannot be read", async () => {
    vi.mocked(api.getWithMeta).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(pageOf([run()]));
    renderList();

    expect(await screen.findByText("The runs could not be loaded.")).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Ran")).toBeDefined();
  });
});

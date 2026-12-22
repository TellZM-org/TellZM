/**
 * The run history page (spec 080, T068). The summary links here with `?ruleId=`; the page starts the
 * list from that rule and any `status` the URL names. An open run is `?run=<id>`: read on load, and
 * written with `router.replace` when a run is opened or closed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../../../../../../../src/lib/api-client";

vi.mock("../../../../../../../src/lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../../../../src/lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: vi.fn(), getWithMeta: vi.fn(), post: vi.fn() } };
});

// The address the page is at, and its query string, which each test sets before rendering.
const nav = vi.hoisted(() => ({ search: "ruleId=r1&status=FAILED", replace: vi.fn() }));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
  usePathname: () => "/acme/workflows/wf-1/runs",
  useRouter: () => ({ replace: nav.replace }),
}));

vi.mock("../../../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));

import WorkflowRunsPage from "../page";
import { routeParams } from "../../../../../../../src/__tests__/route-params";

const WORKFLOW = {
  id: "wf-1",
  name: "Weekly",
  rules: [{ id: "r1", summary: "When a task is created", needsConversion: false }],
  permissions: { canEdit: true, canDelete: false, canApprove: false, canChangeOwner: false },
};

const RUN = {
  id: "run-9",
  ruleId: "r1",
  ruleSummary: "When a task is created",
  status: "CANCELLED",
  reason: "Cancelled by Dana",
  eventType: "task.created",
  item: { kind: "task", id: "t1", title: "Write report", projectId: "p1", projectSlug: "ops" },
  actor: { id: "u1", name: "Dana" },
  startedAt: "2026-12-16T10:00:00.000Z",
  durationMs: 120,
  conditionResults: [],
  steps: [],
  definitionHash: "h1",
};

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <WorkflowRunsPage params={routeParams({ workspaceSlug: "acme", workflowId: "wf-1" })} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  nav.search = "ruleId=r1&status=FAILED";
  nav.replace.mockReset();
  vi.mocked(api.get).mockReset();
  vi.mocked(api.getWithMeta).mockReset();
  vi.mocked(api.get).mockImplementation(async (path: string) => (path.startsWith("/workflow-runs/") ? RUN : WORKFLOW));
  vi.mocked(api.getWithMeta).mockResolvedValue({ data: [], meta: { page: 1, pageSize: 25, total: 0 } });
});

afterEach(cleanup);

describe("the run history page", () => {
  it("starts the list from the rule and the outcome in the URL", async () => {
    renderPage();

    await waitFor(() =>
      expect(api.getWithMeta).toHaveBeenCalledWith("/workflows/wf-1/runs?ruleId=r1&status=FAILED&page=1&pageSize=25"),
    );
    expect(screen.getByRole("button", { name: "Remove Failed" })).toBeDefined();
  });

  it("names the workflow and links back to it", async () => {
    renderPage();

    expect(await screen.findByText("Weekly")).toBeDefined();
    const back = screen.getByRole("link", { name: "Back to workflow" });
    expect(back.getAttribute("href")).toBe("/acme/workflows/wf-1");
  });
});

describe("the open run in the URL", () => {
  it("opens the run the address names, on load", async () => {
    nav.search = "ruleId=r1&run=run-9";
    renderPage();

    expect(await screen.findByText("Run details")).toBeDefined();
    await waitFor(() => expect(api.get).toHaveBeenCalledWith("/workflow-runs/run-9"));
  });

  it("writes the run into the address when one is opened, keeping the other parameters", async () => {
    vi.mocked(api.getWithMeta).mockResolvedValue({
      data: [RUN],
      meta: { page: 1, pageSize: 25, total: 1 },
    });
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: /Show run from/ }));

    expect(nav.replace).toHaveBeenCalledWith("/acme/workflows/wf-1/runs?ruleId=r1&status=FAILED&run=run-9", { scroll: false });
  });

  it("removes the run from the address when it is closed", async () => {
    nav.search = "ruleId=r1&run=run-9";
    renderPage();

    fireEvent.click(await screen.findByRole("button", { name: "Close run details" }));

    expect(nav.replace).toHaveBeenCalledWith("/acme/workflows/wf-1/runs?ruleId=r1", { scroll: false });
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api } from "../../../../lib/api-client";
import type { RunDetailView } from "../../../../hooks/useWorkflowRuns";
import { RunDetail } from "../RunDetail";

vi.mock("../../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: vi.fn(), post: vi.fn() } };
});

vi.mock("../../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));

function queuedWebhookRun(): RunDetailView {
  return {
    id: "run1",
    ruleId: "r1",
    ruleSummary: "Send webhook",
    status: "SUCCESS",
    reason: null,
    eventType: "task.created",
    item: { kind: "task", id: "t1", title: "Item", projectId: "p1", projectSlug: "ops" },
    actor: null,
    startedAt: "2026-12-16T10:00:00.000Z",
    durationMs: 10,
    conditionResults: [],
    definitionHash: "h1",
    steps: [
      {
        stepId: "s1",
        type: "webhook.deliver",
        label: "Send to webhook",
        status: "succeeded",
        attempt: 1,
        plainReason: null,
        startedAt: "2026-12-16T10:00:00.500Z",
        finishedAt: "2026-12-16T10:00:00.800Z",
        details: { queued: true, endpointId: "ep1" },
      },
    ],
  };
}

describe("RunDetail queued webhook step", () => {
  beforeEach(() => {
    vi.mocked(api.get).mockResolvedValue(queuedWebhookRun());
  });
  afterEach(cleanup);

  it("says the delivery was queued, not that it succeeded", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <RunDetail
          workflowId="w1"
          workspaceSlug="acme"
          runId="run1"
          canCancel={false}
          onClose={() => {}}
        />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("Queued for delivery")).toBeInTheDocument();
  });
});

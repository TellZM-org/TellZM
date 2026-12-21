import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError, api } from "../../../../lib/api-client";
import { ToastProvider } from "../../../ui/Toast";
import { ApprovalQueue } from "../ApprovalQueue";

// The queue runs the real approval hooks over a mocked API, so what is tested is what the page sends.

vi.mock("../../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: vi.fn(), post: vi.fn() } };
});

const ROW = {
  id: "ap-1",
  workflowId: "wf-1",
  workflowName: "Weekly digest",
  ownerName: "Ana",
  status: "PENDING",
  requestedBy: { id: "u-2", name: "Ana" },
  requestedAt: "2026-12-01T10:00:00.000Z",
  decidedBy: null,
  decidedAt: null,
  reason: null,
  elevatedSteps: [{ ruleId: "r1", stepId: "s1", actionType: "webhook.deliver", reason: "The workflow's owner cannot send to webhooks" }],
};

let client: QueryClient;

function renderQueue() {
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <ApprovalQueue workspaceId="ws-1" workflowPath={(id) => `/acme/workflows/${id}`} />
      </ToastProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  vi.mocked(api.get).mockReset();
  vi.mocked(api.post).mockReset();
});

afterEach(() => {
  cleanup();
  client.clear();
});

describe("ApprovalQueue", () => {
  it("lists the versions waiting, with the steps that need approval", async () => {
    vi.mocked(api.get).mockResolvedValue([ROW]);
    renderQueue();

    expect(await screen.findByRole("link", { name: "Weekly digest" })).toBeTruthy();
    expect(api.get).toHaveBeenCalledWith("/workspaces/ws-1/workflow-approvals?status=PENDING");
    // The step reads as the action's name and the reason, not the raw type (080 walk UI-D6).
    expect(screen.getByText("Send to webhook")).toBeTruthy();
    expect(screen.getByText(/The workflow's owner cannot send to webhooks/)).toBeTruthy();
  });

  it("approves at once and sends the approval to its workflow", async () => {
    vi.mocked(api.get).mockResolvedValue([ROW]);
    vi.mocked(api.post).mockResolvedValue({ id: "wf-1" });
    renderQueue();

    fireEvent.click(await screen.findByRole("button", { name: "Approve Weekly digest" }));

    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith("/workflows/wf-1/approvals/ap-1/approve"),
    );
  });

  it("asks for a reason before a rejection, and sends the trimmed reason", async () => {
    vi.mocked(api.get).mockResolvedValue([ROW]);
    vi.mocked(api.post).mockResolvedValue({ id: "wf-1" });
    renderQueue();

    fireEvent.click(await screen.findByRole("button", { name: "Reject Weekly digest" }));
    const field = await screen.findByLabelText("Reason");
    fireEvent.change(field, { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    expect(api.post).not.toHaveBeenCalled();
    expect(await screen.findByRole("alert")).toBeTruthy();

    fireEvent.change(field, { target: { value: "  Send it to the audit tool  " } });
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await waitFor(() =>
      expect(api.post).toHaveBeenCalledWith("/workflows/wf-1/approvals/ap-1/reject", { reason: "Send it to the audit tool" }),
    );
  });

  it("says so in plain words when the decision is no longer pending, and reads the queue again", async () => {
    vi.mocked(api.get).mockResolvedValue([ROW]);
    vi.mocked(api.post).mockRejectedValue(new ApiError("APPROVAL_NOT_PENDING", "not pending", 409));
    renderQueue();
    const invalidate = vi.spyOn(client, "invalidateQueries");

    fireEvent.click(await screen.findByRole("button", { name: "Approve Weekly digest" }));

    expect(await screen.findByText(/already decided or replaced by a newer version/)).toBeTruthy();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ["workflowApprovals", "ws-1"] });
  });

  it("says that only admins can review when the server refuses a member", async () => {
    vi.mocked(api.get).mockRejectedValue(new ApiError("FORBIDDEN", "no", 403));
    renderQueue();
    expect(await screen.findByText(/Only workspace owners and admins can review/)).toBeTruthy();
  });

  it("says when nothing waits", async () => {
    vi.mocked(api.get).mockResolvedValue([]);
    renderQueue();
    expect(await screen.findByText("Nothing is waiting for approval.")).toBeTruthy();
    await act(async () => {});
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ApprovalSummary, WorkflowApprovalView } from "../../../../hooks/useWorkflow";
import { ApprovalBanner } from "../ApprovalBanner";

afterEach(cleanup);

const STEP = { ruleId: "r1", stepId: "s1", actionType: "webhook.deliver", reason: "The workflow's owner cannot send to webhooks" };

function summary(overrides: Partial<ApprovalSummary> = {}): ApprovalSummary {
  return {
    id: "ap-1",
    workflowId: "wf-1",
    workflowName: "Weekly",
    ownerName: "Ana",
    status: "APPROVED",
    requestedBy: { id: "u-2", name: "Ana" },
    requestedAt: "2026-12-01T10:00:00.000Z",
    decidedBy: { id: "u-1", name: "Ben" },
    decidedAt: "2026-12-02T09:30:00.000Z",
    reason: null,
    elevatedSteps: [STEP],
    ...overrides,
  };
}

function view(overrides: Partial<WorkflowApprovalView>): WorkflowApprovalView {
  return { state: "not_needed", elevatedSteps: [], ...overrides };
}

const HREF = "/acme/workflows/approvals";

describe("ApprovalBanner", () => {
  it("shows nothing for a workflow that needs no approval", () => {
    const { container } = render(<ApprovalBanner approval={view({})} canApprove approvalsHref={HREF} />);
    expect(container.firstChild).toBeNull();
  });

  it("says who approved the version and when", () => {
    render(
      <ApprovalBanner
        approval={view({ state: "approved", approved: summary(), elevatedSteps: [STEP] })}
        canApprove={false}
        approvalsHref={HREF}
      />,
    );
    expect(screen.getByText(/Approved by Ben on /)).toBeTruthy();
  });

  it("says nothing for an approval with no approver, rather than 'Approved by someone'", () => {
    const { container } = render(
      <ApprovalBanner
        approval={view({ state: "approved", approved: summary({ decidedBy: null, decidedAt: null }), elevatedSteps: [] })}
        canApprove={false}
        approvalsHref={HREF}
      />,
    );
    expect(container.firstChild).toBeNull();
    expect(screen.queryByText(/Approved by/)).toBeNull();
  });

  it("says a version is waiting and that the approved one keeps running", () => {
    render(
      <ApprovalBanner
        approval={view({ state: "pending", pending: summary({ status: "PENDING" }), elevatedSteps: [STEP] })}
        canApprove={false}
        approvalsHref={HREF}
      />,
    );
    expect(screen.getByText(/Waiting for approval\. 1 step needs an admin's approval/)).toBeTruthy();
  });

  it("gives the reason of a rejection", () => {
    render(
      <ApprovalBanner
        approval={view({
          state: "rejected",
          rejected: summary({ status: "REJECTED", decidedBy: { id: "u-1", name: "Ben" }, reason: "Send to the audit tool instead" }),
          elevatedSteps: [STEP],
        })}
        canApprove={false}
        approvalsHref={HREF}
      />,
    );
    expect(screen.getByText(/Rejected by Ben on .*: “Send to the audit tool instead”/)).toBeTruthy();
  });

  it("links an admin to the queue while a version waits, and not a member", () => {
    const pending = view({ state: "pending", pending: summary({ status: "PENDING" }), elevatedSteps: [STEP] });
    const { unmount } = render(<ApprovalBanner approval={pending} canApprove approvalsHref={HREF} />);
    expect(screen.getByRole("link", { name: "Review in approvals" }).getAttribute("href")).toBe(HREF);
    unmount();

    render(<ApprovalBanner approval={pending} canApprove={false} approvalsHref={HREF} />);
    expect(screen.queryByRole("link", { name: "Review in approvals" })).toBeNull();
  });
});

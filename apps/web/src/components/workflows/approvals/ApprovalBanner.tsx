"use client";

import Link from "next/link";
import type { ApprovalSummary, WorkflowApprovalView } from "../../../hooks/useWorkflow";

// The canvas banner for a workflow that needs an admin's approval (spec 080, T104). It says what
// state the workflow is in, who decided and when, and why a version was refused. Nothing is shown
// for a workflow that needs no approval.

export type ApprovalBannerProps = {
  approval: WorkflowApprovalView;
  /** Admins see a way to the queue; other people see the state only. */
  canApprove: boolean;
  approvalsHref: string;
};

export function ApprovalBanner({ approval, canApprove, approvalsHref }: ApprovalBannerProps) {
  if (approval.state === "not_needed") return null;
  // An approval with no approver was made by the system (an admin's own save, or a workflow with
  // no elevated step). Naming "someone" for it is wrong, so the banner says nothing (UI-D11).
  if (approval.state === "approved" && approval.approved !== undefined && approval.approved.decidedBy === null) return null;
  const elevatedCount = approval.elevatedSteps.length;
  const steps = `${elevatedCount} ${elevatedCount === 1 ? "step needs" : "steps need"} an admin's approval`;

  return (
    <div role="status" aria-label="Approval" className="flex flex-wrap items-center justify-between gap-3 border-b border-border bg-warning/10 px-6 py-2 text-sm text-text">
      <div className="min-w-0 space-y-0.5">
        {approval.state === "approved" && approval.approved !== undefined && (
          <p>{decisionLine("Approved", approval.approved)}.</p>
        )}
        {approval.state === "pending" && <p>Waiting for approval. {steps}. The approved version keeps running until this one is decided.</p>}
        {approval.state === "rejected" && approval.rejected !== undefined && (
          <p>
            {decisionLine("Rejected", approval.rejected)}
            {approval.rejected.reason !== null && approval.rejected.reason !== "" ? `: “${approval.rejected.reason}”` : "."}
          </p>
        )}
        {approval.state === "rejected" && approval.rejected === undefined && <p>This version was rejected. {steps}.</p>}
        {approval.state === "never_approved" && <p>Not turned on until an admin approves it. {steps}.</p>}
        {approval.state === "approved" && approval.approved === undefined && <p>Approved.</p>}
      </div>
      {canApprove && (approval.state === "pending" || approval.state === "never_approved") && (
        <Link href={approvalsHref} className="font-medium text-accent hover:text-accent-hover">
          Review in approvals
        </Link>
      )}
    </div>
  );
}

/** "Approved by Ana on Jan 3, 2027, 10:00 AM" (the caller ends the sentence). A decision with no name reads "someone". */
function decisionLine(verb: string, summary: ApprovalSummary): string {
  const by = summary.decidedBy?.name ?? "someone";
  const when = summary.decidedAt !== null ? formatWhen(summary.decidedAt) : "an unknown time";
  return `${verb} by ${by} on ${when}`;
}

export function formatWhen(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

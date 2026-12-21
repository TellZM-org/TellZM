"use client";

import { workflowV2 } from "@axon/shared-types";
import { isActionType } from "../canvas/model";
import { useState } from "react";
import Link from "next/link";
import { Loader2 } from "lucide-react";
import { ApiError } from "../../../lib/api-client";
import {
  APPROVAL_NOT_PENDING,
  useApproveWorkflowApproval,
  useRejectWorkflowApproval,
  useWorkflowApprovals,
} from "../../../hooks/useWorkflowApprovals";
import type { ApprovalSummary } from "../../../hooks/useWorkflow";
import { RejectApprovalDialog } from "./RejectApprovalDialog";
import { formatWhen } from "./ApprovalBanner";

// The admin's queue of workflow versions waiting for approval (spec 080, T104). Approve takes
// effect at once; reject asks for a reason first. A decision the server no longer accepts (409)
// is said in plain words and the queue is read again (see useWorkflowApprovals).

export type ApprovalQueueProps = {
  workspaceId: string;
  /** The detail page for a workflow id. */
  workflowPath: (workflowId: string) => string;
};

/** An action's name from the catalogue ("Send to webhook"); an unknown type shows as it is stored. */
function actionLabel(actionType: string): string {
  return isActionType(actionType) ? workflowV2.ACTIONS[actionType].label : actionType;
}

export function ApprovalQueue({ workspaceId, workflowPath }: ApprovalQueueProps) {
  const query = useWorkflowApprovals(workspaceId, "PENDING");
  const approve = useApproveWorkflowApproval(workspaceId);
  const reject = useRejectWorkflowApproval(workspaceId);
  const [rejecting, setRejecting] = useState<ApprovalSummary | null>(null);

  if (query.isLoading) {
    return <p role="status" className="py-10 text-center text-sm text-text-muted">Loading approvals…</p>;
  }

  if (query.error !== null) {
    const forbidden = query.error instanceof ApiError && query.error.status === 403;
    return (
      <div role="alert" className="rounded-lg border border-border bg-surface p-4 text-sm text-text">
        {forbidden ? "Only workspace owners and admins can review workflow approvals." : "The approvals could not be loaded."}
        {!forbidden && (
          <button type="button" onClick={() => void query.refetch()} className="ml-3 font-medium text-accent hover:text-accent-hover">
            Try again
          </button>
        )}
      </div>
    );
  }

  const rows = query.data ?? [];
  if (rows.length === 0) {
    return <p className="py-10 text-center text-sm text-text-muted">Nothing is waiting for approval.</p>;
  }

  return (
    <>
      <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface" aria-label="Approvals waiting">
        {rows.map((row) => {
          const busy = approve.isPending && approve.variables?.approvalId === row.id;
          return (
            <li key={row.id} className="space-y-3 px-4 py-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <Link href={workflowPath(row.workflowId)} className="font-medium text-text hover:text-accent">
                    {row.workflowName}
                  </Link>
                  <p className="text-xs text-text-muted">
                    Owner: {row.ownerName ?? "Unknown"}
                    {" · "}
                    Requested by {row.requestedBy?.name ?? "someone"} on {formatWhen(row.requestedAt)}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <button
                    type="button"
                    onClick={() => approve.mutate({ workflowId: row.workflowId, approvalId: row.id })}
                    disabled={approve.isPending || reject.isPending}
                    aria-label={`Approve ${row.workflowName}`}
                    className="flex items-center gap-2 rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {busy && <Loader2 size={14} className="animate-spin" />}
                    Approve
                  </button>
                  <button
                    type="button"
                    onClick={() => setRejecting(row)}
                    disabled={approve.isPending || reject.isPending}
                    aria-label={`Reject ${row.workflowName}`}
                    className="rounded-md border border-border px-3 py-1.5 text-sm text-text transition-colors hover:bg-surface-2 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Reject
                  </button>
                </div>
              </div>

              <div>
                <p className="text-xs font-medium uppercase tracking-wider text-text-muted">Steps that need approval</p>
                <ul className="mt-1 space-y-1 text-sm text-text">
                  {row.elevatedSteps.map((step) => (
                    <li key={`${step.ruleId}:${step.stepId}`}>
                      <span className="font-medium">{actionLabel(step.actionType)}</span>
                      {step.reason !== "" && <span className="text-text-muted">: {step.reason}</span>}
                    </li>
                  ))}
                </ul>
              </div>
            </li>
          );
        })}
      </ul>

      <RejectApprovalDialog
        open={rejecting !== null}
        onOpenChange={(open) => {
          if (!open) setRejecting(null);
        }}
        workflowName={rejecting?.workflowName ?? ""}
        submitting={reject.isPending}
        onConfirm={(reason) => {
          if (rejecting === null) return;
          const target = rejecting;
          reject.mutate(
            { workflowId: target.workflowId, approvalId: target.id, reason },
            {
              onSuccess: () => setRejecting(null),
              // A decision no longer pending has nothing left to reject, so the dialog closes with the message.
              onError: (error) => {
                if (error instanceof ApiError && error.code === APPROVAL_NOT_PENDING) setRejecting(null);
              },
            },
          );
        }}
      />
    </>
  );
}

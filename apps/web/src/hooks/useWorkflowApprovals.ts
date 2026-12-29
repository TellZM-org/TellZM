"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, api } from "../lib/api-client";
import { qk } from "../lib/queryKeys";
import { useToast } from "../components/ui/Toast";
import type { ApprovalSummary, WorkflowDetailView } from "./useWorkflow";
import { errorMessage } from "./useWorkflowMutation";

// The approval queue and the two decisions on it (spec 080, T104, contracts/api.md "Approvals").
// Only an admin can call these; a member gets 403 and the page says so.

/** The answer when the approval was superseded or already decided. */
export const APPROVAL_NOT_PENDING = "APPROVAL_NOT_PENDING";

/** The plain message shown for a 409 `APPROVAL_NOT_PENDING`; the queue is read again after it. */
export const NOT_PENDING_MESSAGE = "This request was already decided or replaced by a newer version. The list has been refreshed.";

export function useWorkflowApprovals(workspaceId: string, status: "PENDING" | "APPROVED" = "PENDING") {
  return useQuery({
    queryKey: qk.workflowApprovals(workspaceId, status),
    queryFn: () => api.get<ApprovalSummary[]>(`/workspaces/${workspaceId}/workflow-approvals?status=${status}`),
    enabled: workspaceId !== "",
  });
}

export type ApprovalDecisionInput = { workflowId: string; approvalId: string };
export type RejectApprovalInput = ApprovalDecisionInput & { reason: string };

/**
 * Shared by approve and reject: a 409 means the queue is out of date, so it is read again and
 * the person is told in plain words. Any other failure is shown as it is.
 */
function useDecisionError(workspaceId: string) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return (error: unknown, workflowId: string) => {
    if (error instanceof ApiError && error.code === APPROVAL_NOT_PENDING) {
      toast("error", NOT_PENDING_MESSAGE);
    } else {
      toast("error", errorMessage(error));
    }
    void qc.invalidateQueries({ queryKey: ["workflowApprovals", workspaceId] });
    void qc.invalidateQueries({ queryKey: qk.workflow(workflowId) });
  };
}

/** After a decision the queue and the workflow both change, so both are read again. */
function useDecisionSuccess(workspaceId: string) {
  const qc = useQueryClient();
  return (detail: WorkflowDetailView) => {
    qc.setQueryData(qk.workflow(detail.id), detail);
    void qc.invalidateQueries({ queryKey: ["workflowApprovals", workspaceId] });
    void qc.invalidateQueries({ queryKey: qk.workflows(workspaceId) });
  };
}

export function useApproveWorkflowApproval(workspaceId: string) {
  const onError = useDecisionError(workspaceId);
  const onDecided = useDecisionSuccess(workspaceId);
  return useMutation({
    mutationFn: ({ workflowId, approvalId }: ApprovalDecisionInput) =>
      api.post<WorkflowDetailView>(`/workflows/${workflowId}/approvals/${approvalId}/approve`),
    onSuccess: onDecided,
    onError: (error, variables) => onError(error, variables.workflowId),
  });
}

/** The owner or an admin confirms the new address they see. Changed again meanwhile (409): the page reads it anew. */
export function useConfirmAddress(workflowId: string) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: ({ endpointId, url }: { endpointId: string; url: string }) =>
      api.post<WorkflowDetailView>(`/workflows/${workflowId}/addresses/${endpointId}/confirm`, { url }),
    onSuccess: (detail) => qc.setQueryData(qk.workflow(workflowId), detail),
    onError: (error) => {
      toast("error", errorMessage(error));
      void qc.invalidateQueries({ queryKey: qk.workflow(workflowId) });
    },
  });
}

export function useRejectWorkflowApproval(workspaceId: string) {
  const onError = useDecisionError(workspaceId);
  const onDecided = useDecisionSuccess(workspaceId);
  return useMutation({
    mutationFn: ({ workflowId, approvalId, reason }: RejectApprovalInput) =>
      api.post<WorkflowDetailView>(`/workflows/${workflowId}/approvals/${approvalId}/reject`, { reason }),
    onSuccess: onDecided,
    onError: (error, variables) => onError(error, variables.workflowId),
  });
}

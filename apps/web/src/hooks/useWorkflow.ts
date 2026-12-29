"use client";

import { useQuery } from "@tanstack/react-query";
import type { workflowV2 } from "@axon/shared-types";
import { ApiError, api } from "../lib/api-client";
import { qk } from "../lib/queryKeys";

// The workflow detail as `GET /workflows/:id` returns it (spec 080, contracts/api.md). Dates
// arrive as strings. A rule saved before the rebuild comes back read-only (`needsConversion`):
// it has no trigger or steps to draw, so it is listed, never drawn.

export type RuleInput = workflowV2.RuleInput;

export type RuleStatus = {
  id: string;
  isActive: boolean;
  pausedReason: string | null;
  consecutiveFailures: number;
  nextRunAt: string | null;
  summary: string;
};

export type EditableRuleView = RuleInput & RuleStatus & { id: string; needsConversion: false };

export type ReadOnlyRuleView = RuleStatus & { needsConversion: true };

export type RuleView = EditableRuleView | ReadOnlyRuleView;

export type WorkflowPermissionsView = {
  canEdit: boolean;
  canDelete: boolean;
  canApprove: boolean;
  canChangeOwner: boolean;
};

// TODO(shared-types): these approval types are local until `packages/shared-types` exports them.
// The field names follow contracts/api.md and data-model.md (WorkflowApproval, elevatedSteps).

/** One step that needs an admin's approval, as `WorkflowApproval.elevatedSteps` holds it. */
export type ElevatedStep = {
  ruleId: string;
  stepId: string;
  /** The action's catalogue type, for example "webhook.deliver". */
  actionType: string;
  /** Why the owner's own rights do not cover it, in words. */
  reason: string;
};

export type WaitingAddress = { endpointId: string; name: string; url: string | null };

/** The approval state shown in the builder (data-model.md, derived values). */
export type WorkflowApprovalState = "not_needed" | "approved" | "pending" | "rejected" | "never_approved";

/** One `WorkflowApproval` row as the API answers it, with the workflow it belongs to. */
export type ApprovalSummary = {
  id: string;
  workflowId: string;
  workflowName: string;
  ownerName: string | null;
  status: "PENDING" | "APPROVED" | "REJECTED" | "SUPERSEDED";
  requestedBy: { id: string; name: string | null } | null;
  requestedAt: string;
  decidedBy: { id: string; name: string | null } | null;
  decidedAt: string | null;
  reason: string | null;
  elevatedSteps: ElevatedStep[];
};

export type WorkflowApprovalView = {
  state: WorkflowApprovalState;
  pending?: ApprovalSummary;
  approved?: ApprovalSummary;
  /** The latest refusal for the current version, with its reason. Not in contracts/api.md; confirm with the API. */
  rejected?: ApprovalSummary;
  elevatedSteps: ElevatedStep[];
};

export type WorkflowDetailView = {
  id: string;
  name: string;
  description: string | null;
  projectId: string | null;
  isActive: boolean;
  /** Moves on every save and every on/off change; a save must send the version it was made from. */
  version: number;
  owner: { id: string; name: string | null } | null;
  lastEditedBy: { id: string; name: string | null } | null;
  lastEditedAt: string | null;
  rules: RuleView[];
  approval: WorkflowApprovalView;
  /** New addresses to which nothing is sent until the owner or an admin confirms them. `url` only for those who may. */
  waitingAddresses: WaitingAddress[];
  permissions: WorkflowPermissionsView;
};

/** One row of `GET /workspaces/:id/workflows`. */
export type WorkflowListRow = {
  id: string;
  name: string;
  projectId: string | null;
  isActive: boolean;
  ruleCount: number;
  rulesOn: number;
  lastRunAt: string | null;
  lastEditedAt: string | null;
};

/**
 * Retries a read that failed on the network or the server, but not one the server refused
 * (a 4xx such as 404 means the answer is final, so the page shows it at once).
 */
function retryUnlessRefused(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiError && error.status >= 400 && error.status < 500) return false;
  return failureCount < 2;
}

export function useWorkflow(workflowId: string, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: qk.workflow(workflowId),
    queryFn: () => api.get<WorkflowDetailView>(`/workflows/${workflowId}`),
    enabled: workflowId !== "" && (options?.enabled ?? true),
    retry: retryUnlessRefused,
  });
}

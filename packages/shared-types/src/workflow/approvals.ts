// Approvals and the workflow views that carry them (spec 080, R6, contracts/api.md "Approvals" and
// "Pickers and usage"). The API and the web both import these; neither duplicates them.

import type { FieldDescriptor } from "./define.js";

/** A step that needs an admin's approval: which rule and step, what it does, and why the owner cannot do it. */
export type ElevatedStep = { ruleId: string; stepId: string; actionType: string; reason: string };

/** The states of a `WorkflowApproval` row. */
export const APPROVAL_STATUSES = ["PENDING", "APPROVED", "REJECTED", "SUPERSEDED"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

/** One approval as the admin queue and the builder banner show it. */
export type ApprovalSummary = {
  id: string;
  workflowId: string;
  workflowName: string;
  ownerName: string | null;
  status: ApprovalStatus;
  contentHash: string;
  requestedBy: { id: string; name: string | null };
  requestedAt: Date;
  decidedBy: { id: string; name: string | null } | null;
  decidedAt: Date | null;
  reason: string | null;
  elevatedSteps: ElevatedStep[];
};

/** `not_needed`: the current definition needs no approval. `pending`: it waits for one. */
export type WorkflowApprovalState = "not_needed" | "pending" | "approved" | "rejected";

/**
 * The approval block of a workflow detail. `pending` is the request waiting now; `approved` is the approval of the
 * current definition when it has one; `rejected` is the latest rejection of the current definition, so the banner can
 * show its reason.
 */
export type WorkflowApprovalView = {
  state: WorkflowApprovalState;
  pending?: ApprovalSummary;
  approved?: ApprovalSummary;
  rejected?: ApprovalSummary;
  elevatedSteps: ElevatedStep[];
};

/** The builder header's usage (contracts/api.md, `GET /workspaces/:workspaceId/workflow-usage`). */
export type WorkflowUsageView = {
  rulesOn: number;
  rulesAllowance: number | null;
  runsThisMonth: number;
  runsAllowance: number | null;
  period: string;
  enforcement: "report" | "enforce";
};

/** A recipe the builder offers to start from (contracts/api.md, `GET /workspaces/:workspaceId/workflow-recipes`). */
export type WorkflowRecipeView = {
  key: string;
  name: string;
  description: string;
  inputs: FieldDescriptor[];
};

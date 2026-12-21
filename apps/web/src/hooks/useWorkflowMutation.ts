"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { workflowV2 } from "@axon/shared-types";
import { ApiError, api } from "../lib/api-client";
import { qk } from "../lib/queryKeys";
import { apiPath } from "../lib/api-path";
import { useToast } from "../components/ui/Toast";
import type { WorkflowDetailView, WorkflowListRow } from "./useWorkflow";

// Every mutation here surfaces its failure as a toast, except a save the server refused for
// its content or its version: the detail page shows those on the step that caused them.

/** Codes a definition save answers with when the page must show the refusal itself. */
const SAVE_REFUSALS = new Set(["VALIDATION_ERROR", "WORKFLOW_VERSION_CONFLICT", "WORKFLOW_NEEDS_CONVERSION"]);

export function isSaveRefusal(error: unknown): boolean {
  return error instanceof ApiError && SAVE_REFUSALS.has(error.code);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error && error.message !== "" ? error.message : "Something went wrong. Try again.";
}

type WorkflowUpdateInput = {
  name?: string;
  description?: string;
  isActive?: boolean;
};

/** What a rule's switch answers: the rule's state, and the workflow's version after the switch. */
export type RuleStateResult = { ruleId: string; isActive: boolean; pausedReason: string | null; version: number };

/** `POST /workspaces/:id/workflows`. A workflow is always created off; a recipe fills its rules. */
export type WorkflowCreateInput = {
  name: string;
  description?: string;
  projectId?: string;
  recipe?: { key: string; inputs: Record<string, unknown> };
};

/** The body of `POST /workflows/:id/test` (contracts/api.md): the unsaved rule, and an item or a sample. */
export type TestRuleInput = {
  rule: workflowV2.RuleInput;
  item?: { kind: workflowV2.WorkflowItemKind; id: string };
  sample?: Record<string, unknown>;
};

/** Turns one rule on or off in a detail, and clears its paused reason when it turns on (as the server does). */
export function withRuleState(detail: WorkflowDetailView, ruleId: string, isActive: boolean, pausedReason?: string | null): WorkflowDetailView {
  return {
    ...detail,
    rules: detail.rules.map((rule) =>
      rule.id === ruleId ? { ...rule, isActive, pausedReason: pausedReason ?? (isActive ? null : rule.pausedReason) } : rule,
    ),
  };
}

export function useCreateWorkflow(workspaceId: string) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: (data: WorkflowCreateInput) =>
      api.post<WorkflowDetailView>(`/workspaces/${workspaceId}/workflows`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.workflows(workspaceId) });
      void qc.invalidateQueries({ queryKey: qk.workflowUsage(workspaceId) });
    },
    onError: (error) => toast("error", errorMessage(error)),
  });
}

/**
 * Copies a workflow (`POST /workflows/:id/duplicate`). The copy is off and owned by the caller;
 * the caller navigates to it, so the answer is returned rather than written to the cache.
 */
export function useDuplicateWorkflow(workflowId: string, workspaceId: string) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: (data: { name?: string }) =>
      api.post<WorkflowDetailView>(`/workflows/${workflowId}/duplicate`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.workflows(workspaceId) });
    },
    onError: (error) => toast("error", errorMessage(error)),
  });
}

/**
 * Saves a workflow's whole definition in one request. The body carries the version the
 * draft was made from; the server answers 409 when the workflow moved on since.
 */
export function useSaveWorkflowDefinition(workflowId: string, workspaceId: string) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: (body: workflowV2.WorkflowDefinitionSave) =>
      api.put<WorkflowDetailView>(`/workflows/${workflowId}/definition`, body),
    onSuccess: (detail) => {
      qc.setQueryData(qk.workflow(workflowId), detail);
      void qc.invalidateQueries({ queryKey: qk.workflows(workspaceId) });
    },
    onError: (error) => {
      if (!isSaveRefusal(error)) toast("error", errorMessage(error));
    },
  });
}

/**
 * The workflow's header fields: its name, description, and on/off. An on/off switch shows at
 * once and goes back if the server refuses it (a plan limit or an approval, for example).
 */
export function useUpdateWorkflow(workflowId: string, workspaceId: string) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: (data: WorkflowUpdateInput) =>
      api.patch<WorkflowDetailView>(`/workflows/${workflowId}`, data),
    onMutate: async (data) => {
      await qc.cancelQueries({ queryKey: qk.workflow(workflowId) });
      await qc.cancelQueries({ queryKey: qk.workflows(workspaceId) });
      const detail = qc.getQueryData<WorkflowDetailView>(qk.workflow(workflowId));
      const list = qc.getQueryData<WorkflowListRow[]>(qk.workflows(workspaceId));
      if (detail !== undefined) qc.setQueryData<WorkflowDetailView>(qk.workflow(workflowId), { ...detail, ...data });
      if (list !== undefined) {
        qc.setQueryData<WorkflowListRow[]>(
          qk.workflows(workspaceId),
          list.map((row) => (row.id === workflowId && data.isActive !== undefined ? { ...row, isActive: data.isActive } : row)),
        );
      }
      return { detail, list };
    },
    onSuccess: (saved) => {
      // Only the person's own change (the version moved by one) is written from the answer. Any
      // other version means someone saved in between, so the workflow is read again instead.
      const current = qc.getQueryData<WorkflowDetailView>(qk.workflow(workflowId));
      if (current !== undefined && saved.version === current.version + 1) {
        qc.setQueryData(qk.workflow(workflowId), saved);
      } else {
        void qc.invalidateQueries({ queryKey: qk.workflow(workflowId) });
      }
    },
    onError: (error, _data, context) => {
      if (context?.detail !== undefined) qc.setQueryData(qk.workflow(workflowId), context.detail);
      if (context?.list !== undefined) qc.setQueryData(qk.workflows(workspaceId), context.list);
      toast("error", errorMessage(error));
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: qk.workflows(workspaceId) });
      void qc.invalidateQueries({ queryKey: qk.workflowUsage(workspaceId) });
    },
  });
}

export function useDeleteWorkflow(workflowId: string, workspaceId: string) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: () => api.delete<Record<string, unknown>>(`/workflows/${workflowId}`),
    onSuccess: () => {
      qc.removeQueries({ queryKey: qk.workflow(workflowId) });
      void qc.invalidateQueries({ queryKey: qk.workflows(workspaceId) });
    },
    onError: (error) => toast("error", errorMessage(error)),
  });
}

/**
 * Turns one rule on or off (`PATCH /workflows/:id/rules/:ruleId/state`). Optimistic: the
 * switch moves at once, and a refusal puts it back and says why.
 */
export function useSetRuleActive(workflowId: string, workspaceId: string) {
  const qc = useQueryClient();
  const { toast } = useToast();
  return useMutation({
    mutationFn: ({ ruleId, isActive }: { ruleId: string; isActive: boolean }) =>
      api.patch<RuleStateResult>(`/workflows/${workflowId}/rules/${ruleId}/state`, { isActive }),
    onMutate: async ({ ruleId, isActive }) => {
      await qc.cancelQueries({ queryKey: qk.workflow(workflowId) });
      const previous = qc.getQueryData<WorkflowDetailView>(qk.workflow(workflowId));
      if (previous !== undefined) qc.setQueryData(qk.workflow(workflowId), withRuleState(previous, ruleId, isActive));
      return { previous };
    },
    onSuccess: (result) => {
      const current = qc.getQueryData<WorkflowDetailView>(qk.workflow(workflowId));
      if (current === undefined) return;
      // The person's own switch moved the version by one: take the rule's state and the version.
      // Any other version means someone else saved too, so the workflow is read again instead.
      if (result.version === current.version + 1) {
        qc.setQueryData(qk.workflow(workflowId), {
          ...withRuleState(current, result.ruleId, result.isActive, result.pausedReason),
          version: result.version,
        });
      } else {
        void qc.invalidateQueries({ queryKey: qk.workflow(workflowId) });
      }
    },
    onError: (error, _variables, context) => {
      if (context?.previous !== undefined) qc.setQueryData(qk.workflow(workflowId), context.previous);
      toast("error", errorMessage(error));
      // A refusal leaves the cache as it was; reading the workflow again is the only way to be sure of it.
      void qc.invalidateQueries({ queryKey: qk.workflow(workflowId) });
    },
    // A success does not refetch the detail: the answer already carries the rule's state and the
    // workflow's version, which is all the page compares. A refetch here could read an older
    // version and undo the draft's rebase, so it would show a conflict the person did not cause.
    // A real change by someone else still moves the version in the answer, and the page shows it.
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: qk.workflows(workspaceId) });
      void qc.invalidateQueries({ queryKey: qk.workflowUsage(workspaceId) });
    },
  });
}

/**
 * Dry-runs an unsaved rule (FR-017). Nothing is written, so there is nothing to invalidate. The
 * test panel shows a failure where it sits, so this hook does not also toast it.
 */
export function useTestRule(workflowId: string) {
  return useMutation({
    mutationFn: (data: TestRuleInput) =>
      api.post<workflowV2.TestResult>(apiPath`/workflows/${workflowId}/test`, data),
  });
}

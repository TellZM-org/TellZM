"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { qk } from "../lib/queryKeys";

// The workflow allowances of the company (spec 080, T107, contracts/api.md "Pickers and usage").
// A `null` allowance means unlimited.

// TODO(shared-types): move to `packages/shared-types` with the usage route.
export type WorkflowUsageView = {
  rulesOn: number;
  rulesAllowance: number | null;
  runsThisMonth: number;
  runsAllowance: number | null;
  /** "YYYY-MM", UTC. */
  period: string;
  enforcement: "report" | "enforce";
};

export function useWorkflowUsage(workspaceId: string) {
  return useQuery({
    queryKey: qk.workflowUsage(workspaceId),
    queryFn: () => api.get<WorkflowUsageView>(`/workspaces/${workspaceId}/workflow-usage`),
    enabled: workspaceId !== "",
  });
}

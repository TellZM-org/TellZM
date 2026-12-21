"use client";

import { useQuery } from "@tanstack/react-query";
import type { workflowV2 } from "@axon/shared-types";
import { api } from "../lib/api-client";
import { qk } from "../lib/queryKeys";

// The recipes a new workflow can start from (spec 080, T110/T111, contracts/api.md).

// TODO(shared-types): move to `packages/shared-types` with the recipes route.
export type WorkflowRecipeView = {
  key: string;
  name: string;
  description: string;
  inputs: workflowV2.FieldDescriptor[];
};

export function useWorkflowRecipes(workspaceId: string, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: qk.workflowRecipes(workspaceId),
    queryFn: () => api.get<WorkflowRecipeView[]>(`/workspaces/${workspaceId}/workflow-recipes`),
    enabled: workspaceId !== "" && (options?.enabled ?? true),
    // Recipes change only with a release, so a dialog opened again shows them from the cache.
    staleTime: 5 * 60 * 1000,
  });
}

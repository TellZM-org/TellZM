"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type { CombinedWorkspaceTree } from "@axon/shared-types";
import { api } from "../lib/api-client";

type AllWorkFilters = {
  projectIds?: string[];
  includeProcessTemplates?: boolean;
  assigneeIds?: string[];
  status?: string[];
};

export function useAllWork(workspaceId: string | undefined, filters: AllWorkFilters = {}) {
  const qs = new URLSearchParams();
  if (filters.projectIds?.length) qs.set("projectIds", filters.projectIds.join(","));
  if (filters.includeProcessTemplates === false) qs.set("includeProcessTemplates", "false");
  if (filters.assigneeIds?.length) qs.set("assigneeIds", filters.assigneeIds.join(","));
  if (filters.status?.length) qs.set("status", filters.status.join(","));
  const query = qs.toString();

  return useQuery({
    queryKey: ["all-work", workspaceId ?? "", filters],
    queryFn: () =>
      api.get<CombinedWorkspaceTree>(
        `/workspaces/${workspaceId}/all-work${query ? `?${query}` : ""}`,
      ),
    enabled: !!workspaceId,
    staleTime: 30_000,
  });
}

export function useInvalidateAllWork(workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useCallback(() => {
    if (workspaceId) {
      void qc.invalidateQueries({ queryKey: ["all-work", workspaceId] });
    }
  }, [qc, workspaceId]);
}

"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type { WorkspaceMcpPolicyDTO } from "@axon/shared-types";

export const mcpPolicyKeys = {
  policy: (workspaceId: string) => ["workspaceMcpPolicy", workspaceId] as const,
};

export function useMcpPolicy(workspaceId: string | undefined) {
  return useQuery({
    queryKey: mcpPolicyKeys.policy(workspaceId ?? ""),
    queryFn: () =>
      api.get<WorkspaceMcpPolicyDTO>(`/workspaces/${workspaceId}/mcp-policy`),
    enabled: !!workspaceId,
  });
}

export function useUpdateMcpPolicy(workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (enabled: boolean) =>
      api.patch<WorkspaceMcpPolicyDTO>(
        `/workspaces/${workspaceId}/mcp-policy`,
        { enabled },
      ),
    onSuccess: (data) => {
      qc.setQueryData(mcpPolicyKeys.policy(workspaceId ?? ""), data);
    },
  });
}

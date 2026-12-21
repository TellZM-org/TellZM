"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type { BlueprintPayload, InstancePayload } from "@axon/shared-types";

const reviewKeys = {
  blueprint: (workspaceId: string, templateId: string) =>
    ["review-document", "blueprint", workspaceId, templateId] as const,
  instance: (instanceId: string) =>
    ["review-document", "instance", instanceId] as const,
};

export function useBlueprintReviewDocument(
  workspaceId: string | undefined,
  templateId: string | undefined,
) {
  return useQuery({
    queryKey: reviewKeys.blueprint(workspaceId ?? "", templateId ?? ""),
    queryFn: () =>
      api.get<BlueprintPayload>(
        `/workspaces/${workspaceId}/templates/${templateId}/review-document`,
      ),
    enabled: !!workspaceId && !!templateId,
    staleTime: 30_000,
  });
}

export function useInstanceReviewDocument(instanceId: string | undefined) {
  return useQuery({
    queryKey: reviewKeys.instance(instanceId ?? ""),
    queryFn: () => api.get<InstancePayload>(`/process-review-documents/${instanceId}`),
    enabled: !!instanceId,
    staleTime: 30_000,
  });
}

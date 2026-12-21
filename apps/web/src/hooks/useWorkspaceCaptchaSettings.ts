"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  UpdateWorkspaceCaptchaInput,
  WorkspaceCaptchaSettingsDTO,
} from "@axon/shared-types";
import { api } from "../lib/api-client";

export const captchaSettingsKeys = {
  detail: (workspaceId: string) => ["workspaceCaptchaSettings", workspaceId] as const,
};

export function useWorkspaceCaptchaSettings(workspaceId: string | undefined) {
  return useQuery({
    queryKey: captchaSettingsKeys.detail(workspaceId ?? ""),
    queryFn: () =>
      api.get<WorkspaceCaptchaSettingsDTO>(`/workspaces/${workspaceId}/captcha-settings`),
    enabled: !!workspaceId,
    retry: (failureCount, error) => {
      if (error && typeof error === "object" && "status" in error && error.status === 403) {
        return false;
      }
      return failureCount < 2;
    },
  });
}

export function useUpdateWorkspaceCaptchaSettings(workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: UpdateWorkspaceCaptchaInput) =>
      api.put<WorkspaceCaptchaSettingsDTO>(
        `/workspaces/${workspaceId}/captcha-settings`,
        input,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: captchaSettingsKeys.detail(workspaceId ?? "") });
    },
  });
}

"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type { App, AppTemplateSummary, AppComponentKind } from "@axon/shared-types";

export const templatesKeys = {
  list: () => ["app-templates"] as const,
};

export function useAppTemplates() {
  return useQuery<AppTemplateSummary[]>({
    queryKey: templatesKeys.list(),
    queryFn: () => api.get<AppTemplateSummary[]>("/app-templates"),
    staleTime: 5 * 60_000,
  });
}

export type InstallResult = {
  app: App;
  componentCount: number;
  wireCount: number;
  primitivesCreated: Array<{ kind: AppComponentKind; id: string }>;
};

export function useInstallTemplate(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      templateId,
      name,
      color,
    }: {
      templateId: string;
      name?: string;
      color?: string;
    }) =>
      api.post<InstallResult>(`/app-templates/${templateId}/install`, {
        workspaceId,
        name,
        color,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["apps", workspaceId] });
    },
  });
}

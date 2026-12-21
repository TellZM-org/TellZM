"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

const automationKeys = {
  all: ["page-automations"] as const,
  list: (pageId: string) => ["page-automations", "list", pageId] as const,
  logs: (automationId: string) => ["page-automations", "logs", automationId] as const,
};

export function usePageAutomations(pageId: string | undefined) {
  return useQuery({
    queryKey: automationKeys.list(pageId ?? ""),
    queryFn: () => api.get(`/pages/${pageId}/automations`),
    enabled: !!pageId,
  });
}

export function useCreateAutomation(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.post(`/pages/${pageId}/automations`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: automationKeys.list(pageId) });
    },
  });
}

export function useUpdateAutomation(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown> & { automationId: string }) =>
      api.patch(`/pages/${pageId}/automations/${data.automationId}`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: automationKeys.list(pageId) });
    },
  });
}

export function useDeleteAutomation(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (automationId: string) =>
      api.delete(`/pages/${pageId}/automations/${automationId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: automationKeys.list(pageId) });
    },
  });
}

export function useAutomationLogs(pageId: string, automationId: string | undefined) {
  return useQuery({
    queryKey: automationKeys.logs(automationId ?? ""),
    queryFn: () => api.get(`/pages/${pageId}/automations/${automationId}/logs`),
    enabled: !!automationId,
  });
}

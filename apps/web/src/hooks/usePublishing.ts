"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

// ─── Query Keys ─────────────────────────────────────────────

const publishKeys = {
  all: ["publishing"] as const,
  published: (workspaceId: string) => ["publishing", "list", workspaceId] as const,
  domains: (workspaceId: string) => ["publishing", "domains", workspaceId] as const,
};

// ─── Published Pages ────────────────────────────────────────

export function usePublishedPages(workspaceId: string | undefined) {
  return useQuery({
    queryKey: publishKeys.published(workspaceId ?? ""),
    queryFn: () => api.get(`/workspaces/${workspaceId}/published-pages`),
    enabled: !!workspaceId,
  });
}

export function usePublishPage(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      pageId: string;
      slug?: string;
      mode: string;
      password?: string;
      expiresAt?: string;
      seoTitle?: string;
      seoDescription?: string;
      seoImage?: string;
    }) => api.post(`/workspaces/${workspaceId}/publish`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: publishKeys.published(workspaceId) });
    },
  });
}

export function useUpdatePublishConfig(publishedPageId: string, workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: object) => api.patch(`/published-pages/${publishedPageId}`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: publishKeys.published(workspaceId) });
    },
  });
}

export function useUnpublishPage(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (publishedPageId: string) => api.delete(`/published-pages/${publishedPageId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: publishKeys.published(workspaceId) });
    },
  });
}

// ─── Domains ────────────────────────────────────────────────

export function useDomains(workspaceId: string | undefined) {
  return useQuery({
    queryKey: publishKeys.domains(workspaceId ?? ""),
    queryFn: () => api.get(`/workspaces/${workspaceId}/domains`),
    enabled: !!workspaceId,
  });
}

export function useAddDomain(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (domain: string) => api.post(`/workspaces/${workspaceId}/domains`, { domain }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: publishKeys.domains(workspaceId) });
    },
  });
}

export function useVerifyDomain(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (domainId: string) => api.post(`/domains/${domainId}/verify`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: publishKeys.domains(workspaceId) });
    },
  });
}

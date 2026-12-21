"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

// ─── Query Keys ─────────────────────────────────────────────

const wikiKeys = {
  all: ["wikis"] as const,
  list: (workspaceId: string) => ["wikis", "list", workspaceId] as const,
  detail: (wikiId: string) => ["wikis", "detail", wikiId] as const,
  staleness: (wikiId: string) => ["wikis", "staleness", wikiId] as const,
};

// ─── Wiki CRUD ──────────────────────────────────────────────

export function useWikis(workspaceId: string | undefined) {
  return useQuery({
    queryKey: wikiKeys.list(workspaceId ?? ""),
    queryFn: () => api.get(`/workspaces/${workspaceId}/wikis`),
    enabled: !!workspaceId,
  });
}

export function useWiki(wikiId: string | undefined) {
  return useQuery({
    queryKey: wikiKeys.detail(wikiId ?? ""),
    queryFn: () => api.get(`/wikis/${wikiId}`),
    enabled: !!wikiId,
  });
}

export function useCreateWiki(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { name: string; homePageId: string; description?: string; icon?: string }) =>
      api.post(`/workspaces/${workspaceId}/wikis`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: wikiKeys.list(workspaceId) });
    },
  });
}

export function useUpdateWiki(wikiId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: object) => api.patch(`/wikis/${wikiId}`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: wikiKeys.detail(wikiId) });
      void qc.invalidateQueries({ queryKey: wikiKeys.all });
    },
  });
}

export function useDeleteWiki(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (wikiId: string) => api.delete(`/wikis/${wikiId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: wikiKeys.list(workspaceId) });
    },
  });
}

// ─── Wiki Pages ─────────────────────────────────────────────

export function useAddWikiPage(wikiId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { pageId: string; expertOwnerId?: string }) =>
      api.post(`/wikis/${wikiId}/pages`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: wikiKeys.detail(wikiId) });
    },
  });
}

export function useRemoveWikiPage(wikiId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (pageId: string) => api.delete(`/wikis/${wikiId}/pages/${pageId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: wikiKeys.detail(wikiId) });
    },
  });
}

export function useVerifyWikiPage(wikiId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (pageId: string) => api.post(`/wikis/${wikiId}/pages/${pageId}/verify`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: wikiKeys.detail(wikiId) });
      void qc.invalidateQueries({ queryKey: wikiKeys.staleness(wikiId) });
    },
  });
}

// ─── Staleness ──────────────────────────────────────────────

export function useWikiStaleness(wikiId: string | undefined) {
  return useQuery({
    queryKey: wikiKeys.staleness(wikiId ?? ""),
    queryFn: () => api.get(`/wikis/${wikiId}/staleness`),
    enabled: !!wikiId,
  });
}

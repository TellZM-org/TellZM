"use client";

import { useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

// ─── Query Keys ─────────────────────────────────────────────

const analyticsKeys = {
  all: ["page-analytics"] as const,
  pageStats: (pageId: string) => ["page-analytics", "page", pageId] as const,
  workspaceStats: (workspaceId: string) => ["page-analytics", "workspace", workspaceId] as const,
  pins: () => ["page-analytics", "pins"] as const,
  pinStatus: (pageId: string) => ["page-analytics", "pin-status", pageId] as const,
  recentlyVisited: () => ["page-analytics", "recently-visited"] as const,
  myPages: (workspaceId: string) => ["page-analytics", "my-pages", workspaceId] as const,
  sharedPages: (workspaceId: string) => ["page-analytics", "shared-pages", workspaceId] as const,
  awaitingReview: () => ["page-analytics", "awaiting-review"] as const,
  search: (workspaceId: string) => ["page-analytics", "search", workspaceId] as const,
  exportJob: (jobId: string) => ["page-analytics", "export", jobId] as const,
};

// ─── Analytics ──────────────────────────────────────────────

export function usePageStats(pageId: string | undefined, opts?: { from?: string; to?: string }) {
  const params = new URLSearchParams();
  if (opts?.from) params.set("from", opts.from);
  if (opts?.to) params.set("to", opts.to);
  const qs = params.toString();

  return useQuery({
    queryKey: [...analyticsKeys.pageStats(pageId ?? ""), opts?.from, opts?.to],
    queryFn: () => api.get(`/pages/${pageId}/analytics${qs ? `?${qs}` : ""}`),
    enabled: !!pageId,
  });
}

export function useWorkspacePageStats(workspaceId: string | undefined, opts?: { from?: string; to?: string }) {
  const params = new URLSearchParams();
  if (opts?.from) params.set("from", opts.from);
  if (opts?.to) params.set("to", opts.to);
  const qs = params.toString();

  return useQuery({
    queryKey: [...analyticsKeys.workspaceStats(workspaceId ?? ""), opts?.from, opts?.to],
    queryFn: () => api.get(`/workspaces/${workspaceId}/page-analytics${qs ? `?${qs}` : ""}`),
    enabled: !!workspaceId,
  });
}

// ─── Pins ───────────────────────────────────────────────────

export function usePinPage(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post(`/pages/${pageId}/pin`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: analyticsKeys.pins() });
      void qc.invalidateQueries({ queryKey: analyticsKeys.pinStatus(pageId) });
    },
  });
}

export function useUnpinPage(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.delete(`/pages/${pageId}/pin`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: analyticsKeys.pins() });
      void qc.invalidateQueries({ queryKey: analyticsKeys.pinStatus(pageId) });
    },
  });
}

export function useMyPins() {
  return useQuery({
    queryKey: analyticsKeys.pins(),
    queryFn: () => api.get("/users/me/page-pins"),
  });
}

// ─── Recently Visited / My Pages / Shared ───────────────────

export function useRecentlyVisited() {
  return useQuery({
    queryKey: analyticsKeys.recentlyVisited(),
    queryFn: () => api.get("/users/me/recently-visited"),
  });
}

/** Records a signed-in page view for recently-visited lists (POST /pages/:pageId/views). */
export function useRecordPageView(pageId: string | undefined, workspaceId: string | undefined) {
  const qc = useQueryClient();
  useEffect(() => {
    if (!pageId || !workspaceId) return;
    void api
      .post(`/pages/${pageId}/views`, { workspaceId, isPublic: false })
      .then(() => qc.invalidateQueries({ queryKey: analyticsKeys.recentlyVisited() }))
      .catch(() => {});
  }, [pageId, workspaceId, qc]);
}

export function useMyPages(workspaceId: string | undefined) {
  return useQuery({
    queryKey: analyticsKeys.myPages(workspaceId ?? ""),
    queryFn: () => api.get(`/workspaces/${workspaceId}/my-pages`),
    enabled: !!workspaceId,
  });
}

export function useSharedPages(workspaceId: string | undefined) {
  return useQuery({
    queryKey: analyticsKeys.sharedPages(workspaceId ?? ""),
    queryFn: () => api.get(`/workspaces/${workspaceId}/shared-pages`),
    enabled: !!workspaceId,
  });
}

export function useAwaitingReview() {
  return useQuery({
    queryKey: analyticsKeys.awaitingReview(),
    queryFn: () => api.get("/users/me/pages-awaiting-review"),
  });
}

// ─── Advanced Search ────────────────────────────────────────

export function useAdvancedSearch(workspaceId: string) {
  return useMutation({
    mutationFn: (data: {
      query?: string;
      filters?: object;
      sort?: object;
      limit?: number;
      cursor?: string;
    }) => api.post(`/workspaces/${workspaceId}/pages/search/advanced`, data),
  });
}

// ─── Export ─────────────────────────────────────────────────

export function useExportPage(workspaceId: string) {
  return useMutation({
    mutationFn: (data: { pageId: string; format?: string }) =>
      api.post(`/workspaces/${workspaceId}/pages/${data.pageId}/export`, { format: data.format }),
  });
}

export function useExportStatus(jobId: string | undefined) {
  return useQuery({
    queryKey: analyticsKeys.exportJob(jobId ?? ""),
    queryFn: () => api.get(`/export-jobs/${jobId}`),
    enabled: !!jobId,
    refetchInterval: 2000, // Poll while export is in progress
  });
}

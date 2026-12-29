"use client";

import { useQuery, useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type { ActionResultDTO } from "@axon/shared-types";
import { api } from "../lib/api-client";

const templateKeys = {
  all: ["page-templates"] as const,
  list: (workspaceId: string) => ["page-templates", "list", workspaceId] as const,
  detail: (id: string) => ["page-templates", "detail", id] as const,
  versions: (id: string) => ["page-templates", "versions", id] as const,
  gallery: ["page-templates", "gallery"] as const,
  categories: ["page-templates", "categories"] as const,
  preview: (id: string) => ["page-templates", "preview", id] as const,
  instance: (pageId: string) => ["page-templates", "instance", pageId] as const,
};

export function usePageTemplates(workspaceId: string | undefined, filters?: Record<string, string>) {
  const params = new URLSearchParams(filters);
  const qs = params.toString();

  return useQuery({
    queryKey: [...templateKeys.list(workspaceId ?? ""), filters],
    queryFn: async () => {
      const result = await api.get<{ items: unknown[]; nextCursor: string | null }>(`/workspaces/${workspaceId}/page-templates${qs ? `?${qs}` : ""}`);
      return result.items;
    },
    enabled: !!workspaceId,
  });
}

export function usePageTemplate(templateId: string | undefined) {
  return useQuery({
    queryKey: templateKeys.detail(templateId ?? ""),
    queryFn: () => api.get(`/page-templates/${templateId}`),
    enabled: !!templateId,
  });
}

export function useCreateTemplate(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { sourcePageId: string; name: string; description?: string; categoryId?: string }) =>
      api.post(`/workspaces/${workspaceId}/page-templates`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: templateKeys.list(workspaceId) });
    },
  });
}

export function useUpdateTemplate(templateId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Record<string, unknown>) =>
      api.patch(`/page-templates/${templateId}`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: templateKeys.detail(templateId) });
      void qc.invalidateQueries({ queryKey: templateKeys.all });
    },
  });
}

export function useDeleteTemplate(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (templateId: string) => api.delete(`/page-templates/${templateId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: templateKeys.list(workspaceId) });
    },
  });
}

export function useTemplateVersions(templateId: string | undefined) {
  return useQuery({
    queryKey: templateKeys.versions(templateId ?? ""),
    queryFn: () => api.get(`/page-templates/${templateId}/versions`),
    enabled: !!templateId,
  });
}

export function usePublishVersion(templateId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { blocks: unknown[]; variables: unknown[]; actions: unknown[]; conditions: unknown[]; changelog?: string }) =>
      api.post(`/page-templates/${templateId}/versions`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: templateKeys.versions(templateId) });
      void qc.invalidateQueries({ queryKey: templateKeys.detail(templateId) });
    },
  });
}

export function useVersionDiff(templateId: string | undefined, v1: string | undefined, v2: string | undefined) {
  return useQuery({
    queryKey: [...templateKeys.versions(templateId ?? ""), "diff", v1, v2],
    queryFn: () => api.get(`/page-templates/${templateId}/versions/${v1}/diff/${v2}`),
    enabled: !!templateId && !!v1 && !!v2,
  });
}

export function useInstantiateTemplate(templateId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { variableValues: Record<string, unknown>; workspaceId?: string }) =>
      api.post<{ page: { id: string; title: string }; actions: ActionResultDTO[] }>(`/page-templates/${templateId}/instantiate`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: templateKeys.all });
    },
  });
}

export function usePreviewTemplate(templateId: string) {
  return useMutation({
    mutationFn: (data?: Record<string, unknown>) =>
      api.post(`/page-templates/${templateId}/preview`, data),
  });
}

export function useTemplateInstance(pageId: string | undefined) {
  return useQuery({
    queryKey: templateKeys.instance(pageId ?? ""),
    queryFn: () => api.get(`/pages/${pageId}/template-instance`),
    enabled: !!pageId,
  });
}

export function useUpgradeTemplate(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post(`/pages/${pageId}/template-instance/upgrade`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: templateKeys.instance(pageId) });
    },
  });
}

export function useDismissUpgrade(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post(`/pages/${pageId}/template-instance/dismiss`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: templateKeys.instance(pageId) });
    },
  });
}

export function useGalleryTemplates(filters?: Record<string, string>) {
  return useInfiniteQuery({
    queryKey: [...templateKeys.gallery, filters],
    queryFn: async ({ pageParam }) => {
      const params = new URLSearchParams({ ...filters, limit: "50" });
      if (pageParam) params.set("cursor", pageParam);
      return api.get<{ items: unknown[]; nextCursor: string | null }>(`/gallery/page-templates?${params}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
}

export function useTemplateCategories() {
  return useQuery({
    queryKey: templateKeys.categories,
    queryFn: () => api.get(`/page-template-categories`),
  });
}

export function useTemplatePreview(templateId: string | undefined) {
  return useQuery({
    queryKey: templateKeys.preview(templateId ?? ""),
    queryFn: () => api.get<Record<string, unknown>>(`/page-templates/${templateId}`),
    enabled: !!templateId,
    select: (data) => ({
      id: data.id,
      name: data.name,
      description: data.description,
      blocks: data.blocks,
      thumbnail: data.thumbnail,
    }),
  });
}

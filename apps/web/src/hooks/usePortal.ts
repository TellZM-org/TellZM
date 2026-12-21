"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

// ─── Query Keys ─────────────────────────────────────────────

const portalKeys = {
  all: ["portals"] as const,
  list: (workspaceId: string) => ["portals", "list", workspaceId] as const,
  detail: (portalId: string) => ["portals", "detail", portalId] as const,
  guests: (portalId: string) => ["portals", "guests", portalId] as const,
};

// ─── Portal CRUD ────────────────────────────────────────────

export function usePortals(workspaceId: string | undefined) {
  return useQuery({
    queryKey: portalKeys.list(workspaceId ?? ""),
    queryFn: () => api.get(`/workspaces/${workspaceId}/portals`),
    enabled: !!workspaceId,
  });
}

export function usePortal(portalId: string | undefined) {
  return useQuery({
    queryKey: portalKeys.detail(portalId ?? ""),
    queryFn: () => api.get(`/portals/${portalId}`),
    enabled: !!portalId,
  });
}

export function useCreatePortal(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { name: string; description?: string; branding?: object }) =>
      api.post(`/workspaces/${workspaceId}/portals`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: portalKeys.list(workspaceId) });
    },
  });
}

export function useUpdatePortal(portalId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: object) => api.patch(`/portals/${portalId}`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: portalKeys.detail(portalId) });
      void qc.invalidateQueries({ queryKey: portalKeys.all });
    },
  });
}

export function useDeletePortal(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (portalId: string) => api.delete(`/portals/${portalId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: portalKeys.list(workspaceId) });
    },
  });
}

// ─── Guest Management ───────────────────────────────────────

export function usePortalGuests(portalId: string | undefined) {
  return useQuery({
    queryKey: portalKeys.guests(portalId ?? ""),
    queryFn: () => api.get(`/portals/${portalId}/guests`),
    enabled: !!portalId,
  });
}

export function useInviteGuest(portalId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { email: string; name?: string; pageIds: string[] }) =>
      api.post(`/portals/${portalId}/guests`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: portalKeys.guests(portalId) });
    },
  });
}

export function useRevokeGuest(portalId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (guestId: string) => api.delete(`/portals/${portalId}/guests/${guestId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: portalKeys.guests(portalId) });
    },
  });
}

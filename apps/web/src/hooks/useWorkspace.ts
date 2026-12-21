"use client";

import { useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

type Workspace = {
  id: string;
  name: string;
  slug: string;
  plan: string;
  logoUrl: string | null;
  isPersonal?: boolean;
  companyId: string;
  /** IANA zone the workspace keeps its days in. Date-relative filters resolve
   *  "today" against this so every member sees the same day boundaries. */
  timezone?: string;
};

type Member = {
  id: string;
  userId: string;
  role: string;
  // Spec 078 phase 8: a pending invite past its inviteExpiresAt reads as
  // "expired" (until the daily sweep removes the row).
  status: "pending" | "expired" | "active" | "deactivated";
  isActive: boolean;
  invitedAt: string | null;
  inviteExpiresAt: string | null;
  deactivatedAt: string | null;
  joinedAt: string;
  user: {
    id: string;
    name: string | null;
    email: string;
    avatarUrl: string | null;
  };
};

export function useWorkspaces() {
  return useQuery({
    queryKey: ["workspaces"],
    queryFn: () => api.get<Workspace[]>("/workspaces"),
  });
}

type Me = { id: string; email: string; name: string | null };

export function useMe() {
  return useQuery<Me>({
    queryKey: ["me"],
    queryFn: () => api.get<Me>("/users/me"),
  });
}

export function useWorkspaceBySlug(slug: string | undefined) {
  const { data: workspaces, ...rest } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === slug);
  return { data: workspace, ...rest };
}

export function useWorkspaceMembers(workspaceId: string | undefined) {
  return useQuery({
    queryKey: ["members", workspaceId],
    queryFn: () =>
      api.get<Member[]>(`/workspaces/${workspaceId}/members`),
    enabled: !!workspaceId,
  });
}

/** Names of the workspace's people by id, also of those who left; the address when there is no name. */
export function useMemberNames(workspaceId: string | undefined): Record<string, string> {
  const { data } = useWorkspaceMembers(workspaceId);
  return useMemo(() => Object.fromEntries((data ?? []).map((m) => [m.userId, m.user.name ?? m.user.email])), [data]);
}

/**
 * Transfer workspace ownership (spec 078 phase 8, R35): the current OWNER
 * names an active member who becomes OWNER; the former owner becomes ADMIN
 * server-side. On success the members list is refetched — both rows' roles
 * changed.
 */
export function useTransferWorkspaceOwnership(workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) =>
      api.post<{ ok: boolean }>(`/workspaces/${workspaceId}/transfer-ownership`, { userId }),
    onSuccess: () => {
      if (workspaceId) {
        void qc.invalidateQueries({ queryKey: ["members", workspaceId] });
      }
    },
  });
}

export function useCreateWorkspace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { name: string; slug: string }) =>
      api.post<Workspace>("/workspaces", data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["workspaces"] });
    },
  });
}

export function useUpdateWorkspace() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      workspaceId,
      data,
    }: {
      workspaceId: string;
      data: { name?: string; slug?: string; timezone?: string };
    }) => api.patch<Workspace>(`/workspaces/${workspaceId}`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["workspaces"] });
    },
  });
}

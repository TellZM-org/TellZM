"use client";

import { useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { confirmAccessLoss } from "../lib/access-loss";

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

type Me = {
  id: string;
  email: string;
  name: string | null;
  timezone?: string | null;
  createdAt?: string;
  /** A visitor of the live demo, without an account. */
  isDemoUser?: boolean;
};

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

/**
 * Is the person a guest of this workspace? A guest views projects and tasks and changes nothing (spec 086, FR-015), so
 * screens leave out what would change them. False until known: the server refuses a guest in any case.
 */
export function useIsGuest(workspaceId: string | undefined): boolean {
  const { data: me } = useMe();
  const { data: members } = useWorkspaceMembers(workspaceId);
  return members?.find((member) => member.userId === me?.id)?.role === "GUEST";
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
      // The former owner becomes an admin, and the role Admin can show fewer projects (spec 086).
      confirmAccessLoss((confirmation) =>
        api.post<{ ok: boolean }>(`/workspaces/${workspaceId}/transfer-ownership`, { userId, ...confirmation }),
      ),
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

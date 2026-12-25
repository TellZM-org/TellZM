"use client";

import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProjectPerson } from "@axon/shared-types";
import { api } from "../lib/api-client";
import { useMyCapabilities } from "./useCapabilities";
import { useMe, useWorkspaceMembers } from "./useWorkspace";

export type ProjectMember = {
  id: string;
  userId: string;
  role: string;
  user: { id: string; name: string | null; email: string; avatarUrl: string | null };
};

/** Everybody of the workspace with what they see of this project (spec 086). Only for a project the person can open. */
export function useProjectPeople(projectId: string | undefined): Map<string, ProjectPerson> {
  const { data } = useQuery({
    queryKey: ["projectPeople", projectId],
    queryFn: () => api.get<ProjectPerson[]>(`/projects/${projectId}/people`),
    enabled: !!projectId,
  });
  return useMemo(() => new Map((data ?? []).map((person) => [person.userId, person])), [data]);
}

export function useProjectMembers(projectId: string | undefined) {
  return useQuery({
    queryKey: ["projectMembers", projectId],
    queryFn: () => api.get<ProjectMember[]>(`/projects/${projectId}/members`),
    enabled: !!projectId,
  });
}

/**
 * The server's `canManageProjectMembers` (spec 078 T220/T221b): an owner or admin of the workspace, whoever has
 * `manage_members`, or an owner or admin of the project; never a guest, and nobody until the lists are there.
 */
export function useMayManageProjectMembers(projectId: string | undefined, workspaceId: string | undefined): boolean {
  const { data: me } = useMe();
  const { data: people } = useWorkspaceMembers(projectId ? workspaceId : undefined);
  const { data: members } = useProjectMembers(projectId);
  const { hasCapability } = useMyCapabilities(projectId ? workspaceId : undefined);
  const mine = me && people?.find((person) => person.userId === me.id);
  if (!mine || mine.role === "GUEST") return false;
  const inProject = members?.find((member) => member.userId === me.id)?.role;
  return [mine.role, inProject].some((role) => role === "OWNER" || role === "ADMIN") || hasCapability("manage_members");
}

export function useAddProjectMember(projectId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { userId: string; role: string }) => api.post(`/projects/${projectId}/members`, data),
    onSuccess: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: ["projectMembers", projectId] }),
        qc.invalidateQueries({ queryKey: ["projectPeople", projectId] }),
      ]),
  });
}

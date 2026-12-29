"use client";

import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProjectPerson } from "@axon/shared-types";
import { useRights } from "../components/access/ViewOnly";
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
 * The server's `canManageProjectMembers` (spec 078 T220/T221b, 088): the owner of the workspace, whoever has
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
  return mine.role === "OWNER" || inProject === "OWNER" || inProject === "ADMIN" || hasCapability("manage_members");
}

/**
 * The settings of a project are there for who may change the project, delete it or manage its members (spec 088).
 * `project` is the answer of `GET /projects/:id`. Undefined until the rights are there.
 */
export function useMayOpenProjectSettings(
  projectId: string,
  project: { workspaceId: string; managesMembersAsAdmin?: boolean } | undefined,
): boolean | undefined {
  const rights = useRights();
  const { hasCapability, isPending } = useMyCapabilities(project?.workspaceId);
  if (isPending) return undefined;
  if (rights.isGuest) return false;
  return (
    rights.mayEditProject(projectId).allowed ||
    rights.mayDeleteProject(projectId).allowed ||
    hasCapability("manage_members") ||
    project?.managesMembersAsAdmin === true
  );
}

/**
 * Who gives or takes the role Owner of a project (spec 088): an owner of the project or of the workspace, and whoever
 * has `manage_members`. The server refuses everybody else.
 */
export function useMayChangeProjectOwner(projectId: string | undefined, workspaceId: string | undefined): boolean {
  const { data: me } = useMe();
  const { data: people } = useWorkspaceMembers(projectId ? workspaceId : undefined);
  const { data: members } = useProjectMembers(projectId);
  const { hasCapability } = useMyCapabilities(projectId ? workspaceId : undefined);
  if (!me) return false;
  const isOwner = [people, members].some((list) => list?.some((person) => person.userId === me.id && person.role === "OWNER"));
  return isOwner || hasCapability("manage_members");
}

export function useAddProjectMember(projectId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { userId: string; role: string }) => api.post(`/projects/${projectId}/members`, data),
    onSuccess: () =>
      Promise.all([
        // Whose project it is decides about "own" and "team".
        qc.invalidateQueries({ queryKey: ["myCapabilities"] }),
        qc.invalidateQueries({ queryKey: ["projectMembers", projectId] }),
        qc.invalidateQueries({ queryKey: ["projectPeople", projectId] }),
      ]),
  });
}

"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { capabilityKeys } from "./useCapabilities";
import { useSpaceMutation } from "./useSpaces";

type Project = {
  id: string;
  workspaceId: string;
  slug: string;
  name: string;
  description: string | null;
  color: string | null;
  icon: string | null;
  status: string;
  defaultView: string;
  sortOrder: number;
  _count: { sections: number; tasks: number };
  /** In the list of a workspace: may the person change who is in this project? */
  canManageMembers?: boolean;
};

type Section = {
  id: string;
  name: string;
  color: string | null;
  sortOrder: number;
  parentSectionId: string | null;
  isMilestone: boolean;
  _count: { tasks: number };
};

export function useProjects(workspaceId: string | undefined) {
  return useQuery({
    queryKey: ["projects", workspaceId],
    queryFn: () => api.get<Project[]>(`/workspaces/${workspaceId}/projects`),
    enabled: !!workspaceId,
  });
}

export function useProject(projectId: string | undefined) {
  return useQuery({
    queryKey: ["project", projectId],
    queryFn: () => api.get<Project>(`/projects/${projectId}`),
    enabled: !!projectId,
  });
}

export function useSections(projectId: string | undefined) {
  return useQuery({
    queryKey: ["sections", projectId],
    queryFn: () => api.get<Section[]>(`/projects/${projectId}/sections`),
    enabled: !!projectId,
  });
}

export function useProjectViews(projectId: string | undefined) {
  return useQuery({
    queryKey: ["projectViews", projectId],
    queryFn: () => api.get<ProjectView[]>(`/projects/${projectId}/views`),
    enabled: !!projectId,
  });
}

type ProjectView = {
  id: string;
  name: string;
  type: string;
  config: Record<string, unknown> | null;
};

export function useCreateProject(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      name: string;
      description?: string;
      color?: string;
    }) => api.post<Project>(`/workspaces/${workspaceId}/projects`, data),
    onSuccess: () => {
      // The new project is mine: "own" and "team" are asked with the list of my projects (spec 088).
      void qc.invalidateQueries({ queryKey: capabilityKeys.mine(workspaceId) });
      void qc.invalidateQueries({ queryKey: ["projects", workspaceId] });
    },
  });
}

// Feature #6 — projects linked to a Space.
export function useSpaceProjects(spaceId: string | undefined) {
  return useQuery({
    queryKey: ["space-projects", spaceId],
    queryFn: () => api.get<Project[]>(`/spaces/${spaceId}/projects`),
    enabled: !!spaceId,
  });
}

export function useCreateSpaceProject(spaceId: string, workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (data: { name: string }) =>
      api.post<Project>(`/workspaces/${workspaceId}/projects`, { name: data.name, spaceId }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: capabilityKeys.mine(workspaceId ?? "") });
      void qc.invalidateQueries({ queryKey: ["space-projects", spaceId] });
      void qc.invalidateQueries({ queryKey: ["projects", workspaceId] });
    },
  });
}

/** Link an already-existing workspace project to this space (sets its spaceId). */
export function useLinkSpaceProject(spaceId: string, workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (projectId: string) =>
      api.post<Project>(`/spaces/${spaceId}/projects`, { projectId }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["space-projects", spaceId] });
      void qc.invalidateQueries({ queryKey: ["projects", workspaceId] });
    },
  });
}

/** Unlink a project from this space (clears its spaceId; the project is kept). */
export function useUnlinkSpaceProject(spaceId: string, workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (projectId: string) =>
      api.delete<Project>(`/spaces/${spaceId}/projects/${projectId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["space-projects", spaceId] });
      void qc.invalidateQueries({ queryKey: ["projects", workspaceId] });
    },
  });
}

export function useCreateSection(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { name: string; color?: string }) =>
      api.post<Section>(`/projects/${projectId}/sections`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["sections", projectId] });
    },
  });
}

export function useUpdateViewConfig(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ viewId, config }: { viewId: string; config: Record<string, unknown> }) =>
      api.patch(`/projects/${projectId}/views/${viewId}`, { config }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["projectViews", projectId] });
    },
  });
}

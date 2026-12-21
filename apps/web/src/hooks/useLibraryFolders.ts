"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

export type FolderKind = "diagram" | "whiteboard";

export type LibraryFolderDTO = {
  id: string;
  kind: FolderKind;
  workspaceId: string;
  parentId: string | null;
  name: string;
  ownerId: string;
  createdAt: string;
  updatedAt: string;
};

export type FolderPermissionLevel = "FOLDER_ACCESS" | "VIEW" | "EDIT";

export type FolderPermissionDTO = {
  id: string;
  folderKind: FolderKind;
  folderId: string;
  subjectType: "USER" | "TEAM" | "WORKSPACE";
  subjectId: string;
  level: FolderPermissionLevel;
  grantedById: string;
  grantedAt: string;
};

const foldersKey = (wsId: string | undefined, kind: FolderKind) => ["libraryFolders", kind, wsId] as const;
const permsKey = (kind: FolderKind, folderId: string) => ["libraryFolderPerms", kind, folderId] as const;

export function useLibraryFolders(workspaceId: string | undefined, kind: FolderKind) {
  return useQuery({
    queryKey: foldersKey(workspaceId, kind),
    queryFn: () => api.get<LibraryFolderDTO[]>(`/workspaces/${workspaceId}/library/${kind}/folders`),
    enabled: !!workspaceId,
  });
}

export function useCreateLibraryFolder(workspaceId: string, kind: FolderKind) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { name: string; parentId?: string | null }) =>
      api.post<LibraryFolderDTO>(`/workspaces/${workspaceId}/library/${kind}/folders`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: foldersKey(workspaceId, kind) });
    },
  });
}

export function useUpdateLibraryFolder(workspaceId: string, kind: FolderKind) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { folderId: string; patch: { name?: string; parentId?: string | null } }) =>
      api.patch<LibraryFolderDTO>(`/library/${kind}/folders/${data.folderId}`, data.patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: foldersKey(workspaceId, kind) });
    },
  });
}

export function useDeleteLibraryFolder(workspaceId: string, kind: FolderKind) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (folderId: string) => api.delete(`/library/${kind}/folders/${folderId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: foldersKey(workspaceId, kind) });
    },
  });
}

export function useFolderPermissions(kind: FolderKind, folderId: string | undefined) {
  return useQuery({
    queryKey: permsKey(kind, folderId ?? ""),
    queryFn: () => api.get<FolderPermissionDTO[]>(`/library/${kind}/folders/${folderId}/permissions`),
    enabled: !!folderId,
  });
}

export function useGrantFolderPermission(kind: FolderKind, folderId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      subjectType: "USER" | "TEAM" | "WORKSPACE";
      subjectId: string;
      level: FolderPermissionLevel;
    }) => api.put<FolderPermissionDTO>(`/library/${kind}/folders/${folderId}/permissions`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: permsKey(kind, folderId) });
      // Folder visibility on the nav depends on grants — refresh both libraries.
      void qc.invalidateQueries({ queryKey: ["libraryFolders"] });
    },
  });
}

export function useRevokeFolderPermission(kind: FolderKind, folderId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (permissionId: string) =>
      api.delete(`/library/${kind}/folders/${folderId}/permissions/${permissionId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: permsKey(kind, folderId) });
      void qc.invalidateQueries({ queryKey: ["libraryFolders"] });
    },
  });
}

export function useMoveWhiteboardToFolder(workspaceId: string, kind: FolderKind) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { whiteboardId: string; folderId: string | null }) =>
      api.patch(`/whiteboards/${data.whiteboardId}/folder`, { folderId: data.folderId }),
    onSuccess: () => {
      // Library query keys are owned by useWhiteboards — broad-invalidate.
      void qc.invalidateQueries({ queryKey: ["whiteboards", "library"] });
      void qc.invalidateQueries({ queryKey: foldersKey(workspaceId, kind) });
    },
  });
}

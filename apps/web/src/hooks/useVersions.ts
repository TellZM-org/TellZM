"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  EntityKind,
  EntitySnapshotDTO,
  EntitySnapshotWithPayloadDTO,
} from "@axon/shared-types";
import { api } from "../lib/api-client";

/**
 * React Query hooks for the entity version history UI.
 *
 * REST contracts (see apps/api/src/routes/versions.route.ts):
 *   GET    /:entityType/:entityId/versions
 *   GET    /:entityType/:entityId/versions/:snapshotId
 *   POST   /:entityType/:entityId/versions
 *   POST   /versions/:snapshotId/restore
 *   PATCH  /versions/:snapshotId
 *   DELETE /versions/:snapshotId
 *
 * The API expects singular-lowercase entity params: `page`, `whiteboard`,
 * `diagram`, `workflow` — produced by `entityTypeToPath`. The plural form is
 * only used for cross-store cache invalidation (see `entityCachePrefix`),
 * which matches the existing codebase convention (`["pages"]`, `["whiteboards"]`,
 * `["workflows"]`).
 */

const qk = {
  versionsList: (entityType: EntityKind, entityId: string) =>
    ["versions", "list", entityType, entityId] as const,
  versionPayload: (snapshotId: string) => ["versions", "payload", snapshotId] as const,
};

const entityTypeToPath = (entityType: EntityKind): string => entityType.toLowerCase();

/** Plural cache prefix used by existing entity hooks (see usePages, useWhiteboards). */
const entityCachePrefix = (entityType: EntityKind): readonly string[] => {
  switch (entityType) {
    case "PAGE":
      return ["pages"] as const;
    case "WHITEBOARD":
      return ["whiteboards"] as const;
    case "DIAGRAM":
      return ["diagrams"] as const;
    case "WORKFLOW":
      return ["workflows"] as const;
  }
};

type VersionsListResp = { items: EntitySnapshotDTO[]; nextCursor: string | null };

export function useVersionsList(
  entityType: EntityKind,
  entityId: string,
  enabled = true,
) {
  return useQuery<VersionsListResp>({
    queryKey: qk.versionsList(entityType, entityId),
    enabled: enabled && !!entityId,
    queryFn: () =>
      api.get<VersionsListResp>(
        `/${entityTypeToPath(entityType)}/${entityId}/versions`,
      ),
  });
}

export function useVersionPayload(
  entityType: EntityKind,
  entityId: string,
  snapshotId: string | null,
) {
  return useQuery<EntitySnapshotWithPayloadDTO>({
    queryKey: snapshotId
      ? qk.versionPayload(snapshotId)
      : (["versions", "payload", "none"] as const),
    enabled: !!snapshotId && !!entityId,
    queryFn: () =>
      api.get<EntitySnapshotWithPayloadDTO>(
        `/${entityTypeToPath(entityType)}/${entityId}/versions/${snapshotId!}`,
      ),
  });
}

export function useCreateCheckpoint(entityType: EntityKind, entityId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { label?: string; pinned?: boolean }) =>
      api.post<EntitySnapshotDTO>(
        `/${entityTypeToPath(entityType)}/${entityId}/versions`,
        input,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.versionsList(entityType, entityId) });
    },
  });
}

export function useRestoreVersion(entityType: EntityKind, entityId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (snapshotId: string) =>
      api.post<{ newSnapshot: EntitySnapshotDTO; safetySnapshot: EntitySnapshotDTO }>(
        `/versions/${snapshotId}/restore`,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.versionsList(entityType, entityId) });
      // Re-fetch the entity's own content (list + detail queries).
      // Existing entity hooks key their queries by plural prefix
      // (e.g. ["pages", "detail", id], ["whiteboards", "library", ...]).
      void qc.invalidateQueries({ queryKey: entityCachePrefix(entityType) });
      // A workflow's detail is keyed by its id under `["workflow", id]`, which the plural prefix
      // above does not match, so a restore left the open workflow showing the old version.
      // The key is `qk.workflow(id)` in lib/queryKeys.ts; this file's own `qk` is a different object.
      if (entityType === "WORKFLOW") {
        void qc.invalidateQueries({ queryKey: ["workflow", entityId] });
      }
    },
  });
}

export function usePinVersion(entityType: EntityKind, entityId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { snapshotId: string; isPinned: boolean }) =>
      api.patch<EntitySnapshotDTO>(`/versions/${input.snapshotId}`, {
        isPinned: input.isPinned,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.versionsList(entityType, entityId) });
    },
  });
}

export function useRelabelVersion(entityType: EntityKind, entityId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: { snapshotId: string; label: string | null }) =>
      api.patch<EntitySnapshotDTO>(`/versions/${input.snapshotId}`, {
        label: input.label,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.versionsList(entityType, entityId) });
    },
  });
}

export function useDeleteVersion(entityType: EntityKind, entityId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (snapshotId: string) =>
      api.delete<{ id: string }>(`/versions/${snapshotId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.versionsList(entityType, entityId) });
    },
  });
}

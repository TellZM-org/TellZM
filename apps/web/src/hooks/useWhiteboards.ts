"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  Whiteboard,
  WhiteboardSummary,
  WhiteboardLibraryQuery,
  WhiteboardPermission,
  GrantWhiteboardPermissionInput,
  Scene,
  AddShapeInput,
  UpdateShapePatch,
  AddConnectionInput,
  AutoLayoutInput,
  ExportWhiteboardInput,
  ExportWhiteboardOutput,
} from "@axon/shared-types";
import { api } from "../lib/api-client";
import { getSocket } from "../lib/socket";
import { apiPath, pathSegment } from "../lib/api-path";
import type { DrawioEditor } from "../lib/drawio-patch";
import { pageKeys } from "./usePages";

// ─── Query keys ─────────────────────────────────────────────

const wbKeys = {
  all: ["whiteboards"] as const,
  library: (workspaceId: string, filters: WhiteboardLibraryQuery) => ["whiteboards", "library", workspaceId, filters] as const,
  detail: (whiteboardId: string) => ["whiteboards", "detail", whiteboardId] as const,
  pageList: (pageId: string) => ["whiteboards", "page", pageId] as const,
  permissions: (whiteboardId: string) => ["whiteboards", "permissions", whiteboardId] as const,
  embeds: (whiteboardId: string) => ["whiteboards", "embeds", whiteboardId] as const,
};

// ─── Library list ───────────────────────────────────────────

export function useLibraryWhiteboards(workspaceId: string | null, filters: WhiteboardLibraryQuery = {}) {
  return useQuery({
    queryKey: wbKeys.library(workspaceId ?? "", filters),
    queryFn: async () => {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(filters)) if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
      return await api.get<{ items: WhiteboardSummary[]; nextCursor: string | null }>(
        `/workspaces/${pathSegment(workspaceId)}/whiteboards-library?${params.toString()}`,
      );
    },
    enabled: !!workspaceId,
  });
}

export function useCreateLibraryWhiteboard(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: string | { title: string; kind?: "whiteboard" | "diagram" }) => {
      const body = typeof input === "string" ? { title: input } : input;
      return await api.post<{ whiteboard: Whiteboard }>(apiPath`/workspaces/${workspaceId}/whiteboards-library`, body);
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["whiteboards", "library", workspaceId] });
    },
  });
}

// ─── Single whiteboard scene ────────────────────────────────

export function useWhiteboardScene(whiteboardId: string | null) {
  return useQuery({
    queryKey: wbKeys.detail(whiteboardId ?? ""),
    queryFn: async () => await api.get<Whiteboard>(apiPath`/whiteboards/${whiteboardId}`),
    enabled: !!whiteboardId,
    // Re-entering a board must not paint from a cached scene: always refetch on
    // mount, and wait for `isFetchedAfterMount` before mounting an editor.
    refetchOnMount: "always",
  });
}

/** In characters: one takes up to three bytes, and the 64 KB are shared by all such requests. */
const KEEPALIVE_LIMIT = 20_000;

type SceneSave = { scene: Scene; ifRevision?: number; wordsInShapes?: boolean; editor?: DrawioEditor };

export function useReplaceScene(whiteboardId: string) {
  const qc = useQueryClient();
  return useMutation({
    // `ifRevision` opts the write into optimistic concurrency: the server applies
    // it only if the whiteboard is still at that scene revision, otherwise it
    // returns 409 STALE_SCENE (see DrawioEditor's reload-to-truth). Callers that
    // want the old unconditional last-write-wins behaviour simply omit it.
    // `wordsInShapes`: this client reads and writes the words in shapes. Without
    // it the server keeps the words it has, see `keepWords` in scene.service.ts.
    // `editor`: which changes of this draw.io editor the scene contains (lib/drawio-patch).
    mutationFn: async (input: Scene | SceneSave) => {
      const body: SceneSave = "scene" in input ? input : { scene: input };
      return await api.put<{ delta: unknown; revision: number }>(
        apiPath`/whiteboards/${whiteboardId}/scene`,
        body,
        {
          headers: { "X-Socket-Id": getSocket()?.id ?? "" },
          // Goes on when the tab closes. A browser refuses it for more than 64 KB.
          keepalive: JSON.stringify(body).length < KEEPALIVE_LIMIT,
        },
      );
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: wbKeys.detail(whiteboardId) });
    },
  });
}

export function useUpdateWhiteboardTitle(whiteboardId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (title: string) => await api.patch<Whiteboard>(apiPath`/whiteboards/${whiteboardId}`, { title }),
    onSuccess: (data) => {
      qc.setQueryData(wbKeys.detail(whiteboardId), data);
      qc.invalidateQueries({ queryKey: ["whiteboards", "library"] });
    },
  });
}

export function useUpdateWhiteboardThumbnail(whiteboardId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (svg: string) => await api.put<{ id: string }>(apiPath`/whiteboards/${whiteboardId}/thumbnail`, { svg }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["whiteboards", "library"] });
    },
  });
}

export function useDeleteWhiteboard() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (whiteboardId: string) =>
      await api.delete<{ id: string; deletedAt: string; affectedEmbeds: number }>(apiPath`/whiteboards/${whiteboardId}`),
    onSuccess: (_data, whiteboardId) => {
      qc.invalidateQueries({ queryKey: wbKeys.detail(whiteboardId) });
      qc.invalidateQueries({ queryKey: ["whiteboards", "library"] });
    },
  });
}

// ─── Lifecycle transitions ──────────────────────────────────

export function usePromoteToLibrary() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (whiteboardId: string) =>
      await api.post<{ whiteboard: Whiteboard; seededPermissions: number; removedHomeBlockId: string }>(
        apiPath`/whiteboards/${whiteboardId}/promote`,
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["whiteboards"] });
    },
  });
}

export function useMoveToPage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { whiteboardId: string; pageId: string; blockPosition?: number; parentBlockId?: string | null }) =>
      await api.post<{ whiteboard: Whiteboard; block: { id: string; pageId: string; position: number } }>(
        apiPath`/whiteboards/${input.whiteboardId}/move-to-page`,
        { pageId: input.pageId, blockPosition: input.blockPosition, parentBlockId: input.parentBlockId },
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["whiteboards"] });
    },
  });
}

// ─── Page-anchored creation ─────────────────────────────────

export function useCreateWhiteboardInPage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { pageId: string; title: string; kind?: "whiteboard" | "diagram"; blockPosition?: number; parentBlockId?: string | null }) =>
      await api.post<{ whiteboard: Whiteboard; block: { id: string; pageId: string; type: string; position: number; props: Record<string, unknown> } }>(
        apiPath`/pages/${input.pageId}/whiteboards`,
        { title: input.title, kind: input.kind, blockPosition: input.blockPosition, parentBlockId: input.parentBlockId },
      ),
    onSuccess: (_data, input) => {
      qc.invalidateQueries({ queryKey: wbKeys.pageList(input.pageId) });
      // The block row is new and the page's version moved: the cached page is stale.
      qc.invalidateQueries({ queryKey: pageKeys.detail(input.pageId) });
    },
  });
}

// ─── Embeds ─────────────────────────────────────────────────

export function useCreateWhiteboardEmbed() {
  return useMutation({
    mutationFn: async (input: { pageId: string; whiteboardId: string; blockPosition?: number; parentBlockId?: string | null }) =>
      await api.post<{ block: { id: string; pageId: string; type: string; position: number; props: Record<string, unknown> } }>(
        apiPath`/pages/${input.pageId}/whiteboard-embeds`,
        { whiteboardId: input.whiteboardId, blockPosition: input.blockPosition, parentBlockId: input.parentBlockId },
      ),
  });
}

export function useDeleteWhiteboardEmbed() {
  return useMutation({
    mutationFn: async (input: { pageId: string; blockId: string }) =>
      await api.delete<{ id: string }>(apiPath`/pages/${input.pageId}/whiteboard-embeds/${input.blockId}`),
  });
}

// ─── Permissions (library only) ─────────────────────────────

export function useWhiteboardPermissions(whiteboardId: string | null) {
  return useQuery({
    queryKey: wbKeys.permissions(whiteboardId ?? ""),
    queryFn: async () => await api.get<WhiteboardPermission[]>(apiPath`/whiteboards/${whiteboardId}/permissions`),
    enabled: !!whiteboardId,
  });
}

export function useGrantPermission(whiteboardId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: GrantWhiteboardPermissionInput) =>
      await api.post<WhiteboardPermission>(apiPath`/whiteboards/${whiteboardId}/permissions`, input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: wbKeys.permissions(whiteboardId) });
    },
  });
}

export function useRevokePermission(whiteboardId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (permissionId: string) =>
      await api.delete<{ id: string }>(apiPath`/whiteboards/${whiteboardId}/permissions/${permissionId}`),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: wbKeys.permissions(whiteboardId) });
    },
  });
}

// ─── Scene mutations (used by editor + AI flow) ────────────

export function useAddShape(whiteboardId: string) {
  return useMutation({
    mutationFn: async (shape: AddShapeInput) =>
      await api.post<{ delta: unknown; shape: unknown }>(apiPath`/whiteboards/${whiteboardId}/shapes`, { shape }),
  });
}

export function useUpdateShape(whiteboardId: string) {
  return useMutation({
    mutationFn: async (input: { shapeId: string; patch: UpdateShapePatch }) =>
      await api.patch<{ delta: unknown; shape: unknown }>(apiPath`/whiteboards/${whiteboardId}/shapes/${input.shapeId}`, { patch: input.patch }),
  });
}

export function useAddConnection(whiteboardId: string) {
  return useMutation({
    mutationFn: async (connection: AddConnectionInput) =>
      await api.post<{ delta: unknown; connection: unknown }>(apiPath`/whiteboards/${whiteboardId}/connections`, { connection }),
  });
}

export function useAutoLayout(whiteboardId: string) {
  return useMutation({
    mutationFn: async (input: AutoLayoutInput) =>
      await api.post<{ delta: unknown; warnings: string[] }>(apiPath`/whiteboards/${whiteboardId}/layout`, input),
  });
}

// ─── Export ─────────────────────────────────────────────────

export function useExportWhiteboard(whiteboardId: string) {
  return useMutation({
    mutationFn: async (input: ExportWhiteboardInput) =>
      await api.post<ExportWhiteboardOutput>(apiPath`/whiteboards/${whiteboardId}/export`, input),
  });
}

// ─── Page-scoped list ───────────────────────────────────────

export function usePageWhiteboards(pageId: string | null) {
  return useQuery({
    queryKey: wbKeys.pageList(pageId ?? ""),
    queryFn: async () =>
      await api.get<Array<{ blockId: string; kind: "anchored" | "embed"; whiteboard: WhiteboardSummary }>>(
        apiPath`/pages/${pageId}/whiteboards`,
      ),
    enabled: !!pageId,
  });
}

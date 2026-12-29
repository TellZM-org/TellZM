"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import type {
  PageDTO,
  PageBlockDTO,
  PagePermissionDTO,
  PageBacklinkDTO,
  PageCommentDTO,
  CreatePageInput,
  UpdatePageInput,
  MovePageInput,
  BatchBlocksInput,
  GrantPagePermissionInput,
  SaveDocumentInput,
  CreatePageCommentInput,
  PageSearchInput,
} from "@axon/shared-types";
import { api } from "../lib/api-client";
import { apiPath, pathSegment } from "../lib/api-path";
import { getSocket } from "../lib/socket";
import { usePagedList } from "./useWorkspaceLists";

// ─── Query Keys ─────────────────────────────────────────────

export const pageKeys = {
  all: ["pages"] as const,
  list: (workspaceId: string) => ["pages", "list", workspaceId] as const,
  detail: (pageId: string) => ["pages", "detail", pageId] as const,
  permissions: (pageId: string) => ["pages", "permissions", pageId] as const,
  backlinks: (pageId: string) => ["pages", "backlinks", pageId] as const,
  comments: (pageId: string) => ["pages", "comments", pageId] as const,
  search: (workspaceId: string, query: string) => ["pages", "search", workspaceId, query] as const,
  embed: (pageId: string, blockId: string) => ["pages", "embed", pageId, blockId] as const,
  subscription: (pageId: string) => ["pages", "subscription", pageId] as const,
};

// ─── Pages ──────────────────────────────────────────────────

export function usePages(
  workspaceId: string | undefined,
  opts?: { parentPageId?: string | null; projectId?: string; status?: string; includeChildren?: boolean },
) {
  const params = new URLSearchParams();
  if (opts?.parentPageId !== undefined) params.set("parentPageId", opts.parentPageId === null ? "null" : opts.parentPageId);
  if (opts?.projectId) params.set("projectId", opts.projectId);
  if (opts?.status) params.set("status", opts.status);
  if (opts?.includeChildren) params.set("includeChildren", "1");
  const qs = params.toString();

  return useQuery({
    queryKey: [...pageKeys.list(workspaceId ?? ""), opts?.parentPageId, opts?.projectId, opts?.status, opts?.includeChildren],
    queryFn: async () => {
      const result = await api.get<{ items: PageDTO[]; nextCursor: string | null }>(`/workspaces/${pathSegment(workspaceId)}/pages${qs ? `?${qs}` : ""}`);
      return result.items;
    },
    enabled: !!workspaceId,
  });
}

export function usePage(pageId: string | undefined) {
  return useQuery({
    queryKey: pageKeys.detail(pageId ?? ""),
    queryFn: () => api.get<PageDTO>(apiPath`/pages/${pageId}`),
    enabled: !!pageId,
  });
}

/** The page as the server has it now, bypassing the cache (the page editor builds itself from this answer). */
export function fetchPageDetail(pageId: string, opts: { signal?: AbortSignal } = {}): Promise<PageDTO> {
  return api.get<PageDTO>(apiPath`/pages/${pageId}`, opts.signal ? { signal: opts.signal } : undefined);
}

export function useCreatePage(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Omit<CreatePageInput, "workspaceId">) =>
      api.post<PageDTO>(apiPath`/workspaces/${workspaceId}/pages`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: pageKeys.list(workspaceId) });
    },
  });
}

export function useUpdatePage(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: UpdatePageInput) => api.patch<PageDTO>(apiPath`/pages/${pageId}`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: pageKeys.detail(pageId) });
      void qc.invalidateQueries({ queryKey: pageKeys.all });
      void qc.invalidateQueries({ queryKey: ["breadcrumb-page", pageId] });
    },
  });
}

export function useDeletePage(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (pageId: string) => api.delete(apiPath`/pages/${pageId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: pageKeys.list(workspaceId) });
    },
  });
}

export function useMovePage(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: MovePageInput) => api.post<PageDTO>(apiPath`/pages/${pageId}/move`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: pageKeys.detail(pageId) });
      void qc.invalidateQueries({ queryKey: pageKeys.all });
    },
  });
}

/** `useMovePage` for lists, where the page is chosen later. What is left out of `to` stays as it is. */
export function usePlacePage() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ pageId, to }: { pageId: string; to: MovePageInput }) => api.post<PageDTO>(apiPath`/pages/${pageId}/move`, to),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: pageKeys.all });
    },
  });
}

/** What a page can be linked to. */
export type PagePlace = { kind: "project" | "space"; id: string };

export type PageRow = Pick<PageDTO, "id" | "title" | "icon" | "parentPageId" | "projectId" | "spaceId" | "childPages">;

function isPageRow(value: unknown): value is PageRow {
  return typeof value === "object" && value !== null && "id" in value && typeof value.id === "string" && "title" in value && typeof value.title === "string";
}

/** The pages of a project or a space that this person can open, each with its sub-pages. */
export function useLinkedPages(workspaceId: string | undefined, place: PagePlace) {
  return usePagedList(
    [...pageKeys.list(workspaceId ?? ""), "linked", place.kind, place.id],
    workspaceId && place.id ? `${apiPath`/workspaces/${workspaceId}/pages`}?limit=200&includeChildren=1&${place.kind}Id=${encodeURIComponent(place.id)}` : undefined,
    isPageRow,
  );
}

/** Every page of the workspace that this person can open, with its place. */
export function useAllPages(workspaceId: string | undefined) {
  return usePagedList(
    [...pageKeys.list(workspaceId ?? ""), "every"],
    workspaceId ? `${apiPath`/workspaces/${workspaceId}/pages`}?limit=200` : undefined,
    isPageRow,
  );
}

/** Every page of the workspace that this person may edit; asked for only when it is needed. */
export function useEditablePages(workspaceId: string | undefined, enabled: boolean) {
  return usePagedList(
    [...pageKeys.list(workspaceId ?? ""), "editable"],
    workspaceId && enabled ? `${apiPath`/workspaces/${workspaceId}/pages`}?limit=200&mayEdit=1` : undefined,
    isPageRow,
  );
}

export function useDuplicatePage(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<PageDTO>(apiPath`/pages/${pageId}/duplicate`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: pageKeys.all });
    },
  });
}

export function useRestorePage(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<PageDTO>(apiPath`/pages/${pageId}/restore`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: pageKeys.all });
    },
  });
}

// ─── Blocks ─────────────────────────────────────────────────

export function useBatchBlocks(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: BatchBlocksInput) =>
      api.post<PageBlockDTO[]>(apiPath`/pages/${pageId}/blocks/batch`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: pageKeys.detail(pageId) });
    },
  });
}

/**
 * `PUT /pages/:pageId/document` (spec 079): the whole page, written only when
 * `baseVersion` is still the page's version. Sends `X-Socket-Id` when this tab
 * has a socket, so its own `page:updated` echo is not sent back to it (R-D10).
 */
export async function putPageDocument(
  pageId: string,
  input: SaveDocumentInput,
  opts: { keepalive?: boolean; signal?: AbortSignal; owner?: string } = {},
): Promise<{ version: number }> {
  const socketId = getSocket()?.id;
  return api.put<{ version: number }>(apiPath`/pages/${pageId}/document`, input, {
    ...(typeof socketId === "string" && socketId !== "" ? { headers: { "X-Socket-Id": socketId } } : {}),
    ...(opts.keepalive ? { keepalive: true } : {}),
    ...(opts.signal ? { signal: opts.signal } : {}),
    // Only as the person the save is made for (T101).
    ...(opts.owner !== undefined ? { owner: opts.owner } : {}),
  });
}

/**
 * The page editor's save answered: the cached page takes the stored version and
 * the saved blocks, so a page opened again from the cache starts where the save
 * left it, and it is marked stale so the next open reads it again. A read of
 * the page sent before the save answered is cancelled: its answer would be
 * older than the save.
 */
export function recordSavedDocument(qc: QueryClient, pageId: string, blocks: SaveDocumentInput["blocks"], version: number): void {
  void qc.cancelQueries({ queryKey: pageKeys.detail(pageId) });
  qc.setQueryData<PageDTO>(pageKeys.detail(pageId), (old) =>
    old === undefined ? old : { ...old, contentVersion: version, blocks: savedBlockRows(old, blocks) },
  );
  void qc.invalidateQueries({ queryKey: pageKeys.detail(pageId), refetchType: "none" });
}

/** The cached rows after a save of `blocks`: the order of the save, each row's other columns as cached. */
function savedBlockRows(old: PageDTO, blocks: SaveDocumentInput["blocks"]): PageBlockDTO[] {
  const cached = new Map((old.blocks ?? []).map((row) => [row.id, row]));
  const rows: PageBlockDTO[] = [];
  blocks.forEach((block, position) => {
    const row = cached.get(block.id);
    if ("opaque" in block) {
      if (row !== undefined) rows.push({ ...row, position, parentBlockId: null });
      return;
    }
    const base: PageBlockDTO = row ?? {
      id: block.id,
      pageId: old.id,
      parentBlockId: null,
      type: block.type as PageBlockDTO["type"],
      content: null,
      props: {},
      position,
      direction: "auto",
      createdById: "",
      updatedById: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    rows.push({
      ...base,
      type: block.type as PageBlockDTO["type"],
      content: block.content,
      props: block.props,
      direction: block.direction ?? "auto",
      position,
      parentBlockId: null,
    });
  });
  return rows;
}

// ─── Permissions ────────────────────────────────────────────

export function usePagePermissions(pageId: string | undefined) {
  return useQuery({
    queryKey: pageKeys.permissions(pageId ?? ""),
    queryFn: () => api.get<PagePermissionDTO[]>(apiPath`/pages/${pageId}/permissions`),
    enabled: !!pageId,
  });
}

export function useGrantPermission(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: GrantPagePermissionInput) =>
      api.post<PagePermissionDTO>(apiPath`/pages/${pageId}/permissions`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: pageKeys.permissions(pageId) });
    },
  });
}

export function useRevokePermission(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (permissionId: string) =>
      api.delete(apiPath`/pages/${pageId}/permissions/${permissionId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: pageKeys.permissions(pageId) });
    },
  });
}

// ─── Search ─────────────────────────────────────────────────

export function useSearchPages(
  workspaceId: string | undefined,
  query: string,
  opts?: Omit<PageSearchInput, "query">,
) {
  const params = new URLSearchParams();
  params.set("query", query);
  if (opts?.status) params.set("status", opts.status);
  if (opts?.ownerId) params.set("ownerId", opts.ownerId);
  if (opts?.projectId) params.set("projectId", opts.projectId);
  if (opts?.limit) params.set("limit", String(opts.limit));

  return useQuery({
    queryKey: [...pageKeys.search(workspaceId ?? "", query), opts],
    queryFn: () => api.get<PageDTO[]>(`/workspaces/${pathSegment(workspaceId)}/pages/search?${params.toString()}`),
    enabled: !!workspaceId && query.length > 0,
  });
}

// ─── Backlinks ──────────────────────────────────────────────

export function usePageBacklinks(pageId: string | undefined) {
  return useQuery({
    queryKey: pageKeys.backlinks(pageId ?? ""),
    queryFn: () => api.get<PageBacklinkDTO[]>(apiPath`/pages/${pageId}/backlinks`),
    enabled: !!pageId,
  });
}

// ─── Comments ───────────────────────────────────────────────

export function usePageComments(pageId: string | undefined) {
  return useQuery({
    queryKey: pageKeys.comments(pageId ?? ""),
    queryFn: () => api.get<PageCommentDTO[]>(apiPath`/pages/${pageId}/comments`),
    enabled: !!pageId,
  });
}

export function useAddPageComment(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreatePageCommentInput) =>
      api.post<PageCommentDTO>(apiPath`/pages/${pageId}/comments`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: pageKeys.comments(pageId) });
    },
  });
}

export function useDeletePageComment(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (commentId: string) =>
      api.delete(apiPath`/pages/${pageId}/comments/${commentId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: pageKeys.comments(pageId) });
    },
  });
}

// ─── Embeds ────────────────────────────────────────────────────

export function useEmbedData(pageId: string | undefined, blockId: string | undefined) {
  return useQuery({
    queryKey: pageKeys.embed(pageId ?? "", blockId ?? ""),
    queryFn: () => api.get(apiPath`/pages/${pageId}/embeds/${blockId}/data`),
    enabled: !!pageId && !!blockId,
  });
}

// ─── Subscriptions ─────────────────────────────────────────────

export function usePageSubscription(pageId: string | undefined) {
  return useQuery({
    queryKey: pageKeys.subscription(pageId ?? ""),
    queryFn: () => api.get<{ subscribed: boolean }>(apiPath`/pages/${pageId}/subscribe`),
    enabled: !!pageId,
  });
}

export function useTogglePageSubscription(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<{ subscribed: boolean }>(apiPath`/pages/${pageId}/subscribe`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: pageKeys.subscription(pageId) });
    },
  });
}

// ─── Button Actions ────────────────────────────────────────────

export function useExecuteButton(pageId: string, blockId: string) {
  return useMutation({
    mutationFn: () => api.post(apiPath`/pages/${pageId}/blocks/${blockId}/execute`),
  });
}

// ─── Comment Resolution ────────────────────────────────────────

export function useResolveComment(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (commentId: string) =>
      api.post(apiPath`/pages/${pageId}/comments/${commentId}/resolve`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: pageKeys.comments(pageId) });
    },
  });
}

export function useUnresolveComment(pageId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (commentId: string) =>
      api.post(apiPath`/pages/${pageId}/comments/${commentId}/unresolve`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: pageKeys.comments(pageId) });
    },
  });
}

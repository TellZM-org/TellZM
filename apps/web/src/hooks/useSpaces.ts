"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  SpaceDTO,
  SpaceCommentDTO,
  SpaceRoleDTO,
  SpaceTemplateDTO,
  SpaceViewerAccessDTO,
  CreateSpaceInput,
  UpdateSpaceInput,
  SpaceRoleInput,
} from "@axon/shared-types";
import type { ProjectedRecord, FieldValue, BaseField, RecordActivityEntry } from "@axon/shared-types";
import { maySpaceEntryBeDeletedBy, maySpaceEntryBeEditedBy } from "@axon/shared-types";
import { ApiError, api } from "../lib/api-client";
import { useToast } from "../components/ui/Toast";
import { useMe } from "./useWorkspace";

type SpaceDetail = SpaceDTO & {
  fields: BaseField[];
  tags: Array<{ id: string; name: string; color: string | null }>;
  viewerAccess?: SpaceViewerAccessDTO;
};

/**
 * What the signed-in person may do in this space, from the same rules the server
 * uses. Everything is refused until the space has loaded.
 */
export function useSpaceRights(spaceId: string | undefined) {
  const { data: space } = useSpace(spaceId);
  const { data: me } = useMe();
  const access = space?.viewerAccess;
  const userId = me?.id;
  return {
    canContribute: access?.canContribute ?? false,
    canManage: access?.canManage ?? false,
    canEdit: (entry: ProjectedRecord): boolean =>
      !!access && !!userId && !entry.isReadOnly && maySpaceEntryBeEditedBy(access, entry, space.fields, userId),
    canDelete: (entry: ProjectedRecord): boolean =>
      !!access && !!userId && maySpaceEntryBeDeletedBy(access, entry, userId),
  };
}

/** A mutation that says why it was refused; callers add their own `onError` only to undo something. */
export function useSpaceMutation<Data, Variables>(options: {
  mutationFn: (variables: Variables) => Promise<Data>;
  onSuccess: () => void;
}) {
  const { toast } = useToast();
  return useMutation({
    ...options,
    onError: (err: Error) => toast("error", err instanceof ApiError ? err.message : "This could not be saved. Try again."),
  });
}

type RecordsPage = { items: ProjectedRecord[]; nextCursor: string | null };

export function useSpaces(workspaceId: string | undefined) {
  return useQuery({
    queryKey: ["spaces", workspaceId],
    queryFn: () => api.get<SpaceDTO[]>(`/workspaces/${workspaceId}/spaces`),
    enabled: !!workspaceId,
  });
}

export function useSpace(spaceId: string | undefined) {
  return useQuery({
    queryKey: ["space", spaceId],
    queryFn: () => api.get<SpaceDetail>(`/spaces/${spaceId}`),
    enabled: !!spaceId,
  });
}

/**
 * The exact cache key for a space-entries query.
 *
 * Exported because the board's optimistic drag-and-drop needs to target this
 * key with setQueryData, which requires an EXACT match — unlike
 * invalidateQueries, which matches on prefix. The board previously hardcoded a
 * four-element key; when a fifth element (communitySort) was added here the
 * hardcoded copy silently stopped matching and every optimistic update became
 * a no-op. Deriving it from one place makes that class of drift impossible.
 */
export function spaceEntriesQueryKey(
  spaceId: string | undefined,
  opts?: { sort?: string; filter?: string; communitySort?: string },
) {
  return ["spaceEntries", spaceId, opts?.sort, opts?.filter, opts?.communitySort] as const;
}

export function useSpaceEntries(
  spaceId: string | undefined,
  opts?: { sort?: string; filter?: string; communitySort?: string },
) {
  const sortParam = opts?.sort ? `&sort=${encodeURIComponent(opts.sort)}` : "";
  const filterParam = opts?.filter ? `&filter=${encodeURIComponent(opts.filter)}` : "";
  // hot / most_voted / most_discussed are ranked server-side from vote and
  // comment data; they cannot be expressed as a field SortSpec.
  const communityParam = opts?.communitySort
    ? `&communitySort=${encodeURIComponent(opts.communitySort)}`
    : "";
  return useQuery({
    queryKey: spaceEntriesQueryKey(spaceId, opts),
    queryFn: () =>
      api.get<RecordsPage>(
        `/spaces/${spaceId}/entries?limit=200${sortParam}${filterParam}${communityParam}`,
      ),
    enabled: !!spaceId,
  });
}

export function useCreateSpace(workspaceId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (data: CreateSpaceInput) => api.post<SpaceDTO>(`/workspaces/${workspaceId}/spaces`, data),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["spaces", workspaceId] }); },
  });
}

export function useUpdateSpace(spaceId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (data: UpdateSpaceInput) => api.patch<SpaceDTO>(`/spaces/${spaceId}`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["space", spaceId] });
      void qc.invalidateQueries({ queryKey: ["spaces"] });
    },
  });
}

export function useDeleteSpace(workspaceId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (spaceId: string) => api.delete(`/spaces/${spaceId}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["spaces", workspaceId] }); },
  });
}

export function useCreateSpaceEntry(spaceId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (data: { values: Record<string, FieldValue> }) => api.post<ProjectedRecord>(`/spaces/${spaceId}/entries`, data),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["spaceEntries", spaceId] }); },
  });
}

export function usePatchSpaceEntry(spaceId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (data: { entryId: string; values: Record<string, FieldValue> }) => api.patch<ProjectedRecord>(`/spaces/${spaceId}/entries/${data.entryId}`, { values: data.values }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["spaceEntries", spaceId] }); },
  });
}

export function useDeleteSpaceEntry(spaceId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (entryId: string) => api.delete(`/spaces/${spaceId}/entries/${entryId}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["spaceEntries", spaceId] }); },
  });
}

/**
 * Change history for a single entry.
 *
 * Space entries are BaseRecords, and base-record.service already logs every
 * create / field update / delete with per-field before-and-after values. The
 * data was being recorded all along and simply never shown.
 */
export function useEntryActivity(
  workspaceId: string | undefined,
  recordId: string | undefined,
) {
  return useQuery({
    queryKey: ["entryActivity", workspaceId, recordId],
    queryFn: () =>
      api.get<{ items: RecordActivityEntry[]; nextCursor: string | null }>(
        `/workspaces/${workspaceId}/base-records/${recordId}/activity?limit=50`,
      ),
    enabled: !!workspaceId && !!recordId,
  });
}

export function useSpaceComments(spaceId: string | undefined, entryId: string | undefined) {
  return useQuery({
    queryKey: ["spaceComments", spaceId, entryId],
    queryFn: () => api.get<SpaceCommentDTO[]>(`/spaces/${spaceId}/entries/${entryId}/comments`),
    enabled: !!spaceId && !!entryId,
  });
}

export function useUpdateSpaceComment(spaceId: string, entryId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: ({ commentId, content }: { commentId: string; content: unknown }) =>
      api.patch(`/spaces/${spaceId}/comments/${commentId}`, { content }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["spaceComments", spaceId, entryId] }); },
  });
}

export function useDeleteSpaceComment(spaceId: string, entryId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (commentId: string) => api.delete(`/spaces/${spaceId}/comments/${commentId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["spaceComments", spaceId, entryId] });
      // The entry list shows a comment count, so it goes stale on delete too.
      void qc.invalidateQueries({ queryKey: ["spaceEntries", spaceId] });
    },
  });
}

export function useAddSpaceComment(spaceId: string, entryId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (data: { content: unknown; parentCommentId?: string; mentionedUserIds?: string[] }) => api.post(`/spaces/${spaceId}/entries/${entryId}/comments`, data),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["spaceComments", spaceId, entryId] }); },
  });
}

export function useSpaceRoles(spaceId: string | undefined) {
  return useQuery({
    queryKey: ["spaceRoles", spaceId],
    queryFn: () => api.get<SpaceRoleDTO[]>(`/spaces/${spaceId}/roles`),
    enabled: !!spaceId,
  });
}

export function useSetSpaceRole(spaceId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (data: SpaceRoleInput) => api.put(`/spaces/${spaceId}/roles`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["spaceRoles", spaceId] });
      void qc.invalidateQueries({ queryKey: ["spaceMembers", spaceId] });
    },
  });
}

export function useSpaceTags(spaceId: string | undefined) {
  return useQuery({
    queryKey: ["spaceTags", spaceId],
    queryFn: () => api.get<Array<{ id: string; name: string; color: string | null }>>(`/spaces/${spaceId}/tags`),
    enabled: !!spaceId,
  });
}

export function useSpaceTemplates(workspaceId: string | undefined) {
  return useQuery({
    queryKey: ["spaceTemplates", workspaceId],
    queryFn: () => api.get<SpaceTemplateDTO[]>(`/workspaces/${workspaceId}/space-templates`),
    enabled: !!workspaceId,
  });
}

export function useConvertToTask(spaceId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (data: { entryId: string; projectId: string; sectionId?: string }) =>
      api.post(`/spaces/${spaceId}/entries/${data.entryId}/convert-to-task`, { projectId: data.projectId, sectionId: data.sectionId }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["spaceEntries", spaceId] }); },
  });
}

export function useSpaceContentTypes(spaceId: string | undefined) {
  return useQuery({
    queryKey: ["spaceContentTypes", spaceId],
    queryFn: () =>
      api.get<
        Array<{
          id: string;
          spaceId: string;
          name: string;
          icon: string | null;
          color: string | null;
          fieldIds: string[];
          fieldOverrides: Record<string, import("@axon/shared-types").ContentTypeFieldOverride>;
          sortOrder: number;
        }>
      >(`/spaces/${spaceId}/content-types`),
    enabled: !!spaceId,
  });
}

export function useCreateSpaceContentType(spaceId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (data: { name: string; icon?: string | null; color?: string | null; fieldIds?: string[]; fields?: Array<{ name: string; type: string; config: Record<string, unknown> }> }) =>
      api.post(`/spaces/${spaceId}/content-types`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["spaceContentTypes", spaceId] });
      void qc.invalidateQueries({ queryKey: ["space", spaceId] });
    },
  });
}

export function useDeleteSpaceContentType() {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (contentTypeId: string) => api.delete(`/space-content-types/${contentTypeId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["spaceContentTypes"] });
      void qc.invalidateQueries({ queryKey: ["space"] });
    },
  });
}

export function useUpdateSpaceContentType(spaceId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (data: {
      contentTypeId: string;
      patch: {
        name?: string;
        icon?: string | null;
        color?: string | null;
        fieldIds?: string[];
        fieldOverrides?: Record<string, unknown>;
        sortOrder?: number;
      };
    }) => api.patch(`/space-content-types/${data.contentTypeId}`, data.patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["spaceContentTypes", spaceId] });
      void qc.invalidateQueries({ queryKey: ["space", spaceId] });
    },
  });
}

export function useToggleReaction(spaceId: string, entryId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (reactionType: string) => api.post(`/spaces/${spaceId}/entries/${entryId}/reactions`, { reactionType }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["spaceEntries", spaceId] }); },
  });
}

export function useCastVote(spaceId: string, entryId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (direction: "up" | "down") => api.post(`/spaces/${spaceId}/entries/${entryId}/vote`, { direction }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["spaceEntries", spaceId] }); },
  });
}

export function useToggleFollow(spaceId: string, entryId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: () => api.post(`/spaces/${spaceId}/entries/${entryId}/follow`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["spaceFollow", entryId] }); },
  });
}

export function useEntryFollow(spaceId: string | undefined, entryId: string | undefined) {
  return useQuery({
    queryKey: ["spaceFollow", entryId],
    queryFn: () => api.get<{ following: boolean; followerCount: number }>(`/spaces/${spaceId}/entries/${entryId}/follow`),
    enabled: !!spaceId && !!entryId,
  });
}

export function useSpacePins(spaceId: string | undefined) {
  return useQuery({
    queryKey: ["spacePins", spaceId],
    queryFn: () => api.get<Array<{ id: string; entryId: string; entry: Record<string, unknown> }>>(`/spaces/${spaceId}/pins`),
    enabled: !!spaceId,
  });
}

export function usePinEntry(spaceId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (entryId: string) => api.post(`/spaces/${spaceId}/pins`, { entryId }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["spacePins", spaceId] }); },
  });
}

export function useUnpinEntry(spaceId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (pinId: string) => api.delete(`/spaces/${spaceId}/pins/${pinId}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["spacePins", spaceId] }); },
  });
}

export function useSpaceActivity(spaceId: string | undefined) {
  return useQuery({
    queryKey: ["spaceActivity", spaceId],
    queryFn: () => api.get<{ items: Array<{ id: string; action: string; actorName: string; targetEntryId: string | null; metadata: unknown; createdAt: string }>; nextCursor: string | null }>(`/spaces/${spaceId}/activity`),
    enabled: !!spaceId,
  });
}

export type SpaceMemberDTO =
  | {
      subjectType: "user";
      roleId: string;
      userId: string;
      name: string | null;
      email: string;
      role: string;
      entryCount: number;
      commentCount: number;
    }
  | {
      subjectType: "team";
      roleId: string;
      teamId: string;
      name: string;
      color: string | null;
      role: string;
      memberCount: number;
    };

export function useSpaceMembers(spaceId: string | undefined) {
  return useQuery({
    queryKey: ["spaceMembers", spaceId],
    queryFn: () => api.get<SpaceMemberDTO[]>(`/spaces/${spaceId}/members`),
    enabled: !!spaceId,
  });
}

export function useRemoveSpaceRole(spaceId: string) {
  const qc = useQueryClient();
  return useSpaceMutation({
    mutationFn: (roleId: string) => api.delete(`/spaces/${spaceId}/roles/${roleId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["spaceRoles", spaceId] });
      void qc.invalidateQueries({ queryKey: ["spaceMembers", spaceId] });
    },
  });
}

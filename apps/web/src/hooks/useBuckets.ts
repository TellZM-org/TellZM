"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type {
  BucketDTO,
  CreateBucketInput,
  UpdateBucketInput,
  AssignBucketInput,
  RemoveAssignmentInput,
  EffectiveBucketDTO,
  BucketGroupedResponse,
  BucketMappingRuleDTO,
  CreateBucketRuleInput,
  UpdateBucketRuleInput,
} from "@axon/shared-types";

export const bucketKeys = {
  list: () => ["buckets"] as const,
  grouped: (filters: Record<string, string | undefined>) =>
    ["buckets", "grouped", filters] as const,
  effective: (entityType: string, entityId: string) =>
    ["buckets", "effective", entityType, entityId] as const,
  rules: () => ["buckets", "rules"] as const,
};

// ─── Queries ───────────────────────────────────────────────

export function useBuckets() {
  return useQuery({
    queryKey: bucketKeys.list(),
    queryFn: () => api.get<BucketDTO[]>("/buckets"),
  });
}

type BucketGroupedFilters = {
  workspaceId?: string;
  entityType?: string;
};

export function useBucketGrouped(filters: BucketGroupedFilters) {
  const params = new URLSearchParams();
  if (filters.workspaceId) params.set("workspaceId", filters.workspaceId);
  if (filters.entityType && filters.entityType !== "all")
    params.set("entityType", filters.entityType);

  const qs = params.toString();
  return useQuery({
    queryKey: bucketKeys.grouped(filters as Record<string, string | undefined>),
    queryFn: () =>
      api.get<BucketGroupedResponse>(`/buckets/grouped${qs ? `?${qs}` : ""}`),
  });
}

export function useEffectiveBucket(
  entityType: string | undefined,
  entityId: string | undefined,
) {
  return useQuery({
    queryKey: bucketKeys.effective(entityType ?? "", entityId ?? ""),
    queryFn: () =>
      api.get<EffectiveBucketDTO>(
        `/buckets/effective/${entityType}/${entityId}`,
      ),
    enabled: !!entityType && !!entityId,
  });
}

// ─── Mutations ─────────────────────────────────────────────

export function useCreateBucket() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateBucketInput) =>
      api.post<BucketDTO>("/buckets", data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: bucketKeys.list() });
    },
  });
}

export function useUpdateBucket() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { bucketId: string; patch: UpdateBucketInput }) =>
      api.patch<BucketDTO>(`/buckets/${data.bucketId}`, data.patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: bucketKeys.list() });
    },
  });
}

export function useDeleteBucket() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (bucketId: string) =>
      api.delete<void>(`/buckets/${bucketId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: bucketKeys.list() });
    },
  });
}

export function useAssignBucket() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: AssignBucketInput) =>
      api.post<void>("/buckets/assign", data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["buckets"] });
    },
  });
}

export function useRemoveAssignment() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: RemoveAssignmentInput) =>
      api.delete<void>("/buckets/assign", data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["buckets"] });
    },
  });
}

// ─── Rules ────────────────────────────────────────────────

export function useBucketRules() {
  return useQuery({
    queryKey: bucketKeys.rules(),
    queryFn: () => api.get<BucketMappingRuleDTO[]>("/buckets/rules"),
  });
}

export function useCreateBucketRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateBucketRuleInput) =>
      api.post<BucketMappingRuleDTO>("/buckets/rules", data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: bucketKeys.rules() });
      void qc.invalidateQueries({ queryKey: ["buckets", "grouped"] });
    },
  });
}

export function useUpdateBucketRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { ruleId: string; patch: UpdateBucketRuleInput }) =>
      api.patch<BucketMappingRuleDTO>(`/buckets/rules/${data.ruleId}`, data.patch),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: bucketKeys.rules() });
      void qc.invalidateQueries({ queryKey: ["buckets", "grouped"] });
    },
  });
}

export function useDeleteBucketRule() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (ruleId: string) =>
      api.delete<void>(`/buckets/rules/${ruleId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: bucketKeys.rules() });
      void qc.invalidateQueries({ queryKey: ["buckets", "grouped"] });
    },
  });
}

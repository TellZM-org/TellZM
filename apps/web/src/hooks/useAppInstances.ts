"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type {
  AppDeleteResult,
  AppDeletionPreview,
  AppInstanceRecord,
  AppInstanceStatus,
  AttachAppInstancePointerInput,
  CreateAppInstanceInput,
  UpdateAppInstanceInput,
} from "@axon/shared-types";

export const instanceKeys = {
  list: (appId: string, status: string) => ["app-instances", appId, status] as const,
  one: (appId: string, instanceId: string) => ["app-instance", appId, instanceId] as const,
};

type ListResp = {
  items: Array<AppInstanceRecord & { createdByName: string }>;
  nextCursor: string | null;
};

const ASK_AGAIN_MS = 2_000;
const ASK_AT_MOST_MS = 20_000;

/** `isExpected`: a form was just sent. A job makes its record a moment later, so the list is asked for again. */
export function useAppInstances(appId: string, status: AppInstanceStatus | "all" = "active", isExpected = false) {
  const [isWaiting, setIsWaiting] = useState(isExpected);
  const query = useQuery<ListResp>({
    queryKey: instanceKeys.list(appId, status),
    queryFn: () => api.get<ListResp>(`/apps/${appId}/instances?status=${status}`),
    enabled: Boolean(appId),
    staleTime: 10_000,
    refetchInterval: isWaiting ? ASK_AGAIN_MS : false,
  });

  useEffect(() => {
    if (!isExpected) return;
    const timer = setTimeout(() => setIsWaiting(false), ASK_AT_MOST_MS);
    return () => clearTimeout(timer);
  }, [isExpected]);

  const count = query.data?.items.length;
  const countBefore = useRef<number>(undefined);
  useEffect(() => {
    if (count === undefined) return;
    countBefore.current ??= count;
    if (count > countBefore.current) setIsWaiting(false);
  }, [count]);

  return { ...query, isWaiting };
}

export type InstanceDetail = {
  instance: AppInstanceRecord;
  primitives: {
    formSubmission: unknown | null;
    project: unknown | null;
    processInstance: unknown | null;
    calendarEvents: unknown[];
    page: unknown | null;
  };
};

export function useAppInstance(appId: string, instanceId: string) {
  return useQuery<InstanceDetail>({
    queryKey: instanceKeys.one(appId, instanceId),
    queryFn: () => api.get<InstanceDetail>(`/apps/${appId}/instances/${instanceId}`),
    enabled: Boolean(appId && instanceId),
    staleTime: 10_000,
  });
}

export function useCreateInstance(appId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateAppInstanceInput) =>
      api.post<AppInstanceRecord>(`/apps/${appId}/instances`, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["app-instances", appId] });
    },
  });
}

export function useUpdateInstance(appId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateAppInstanceInput }) =>
      api.patch<AppInstanceRecord>(`/apps/${appId}/instances/${id}`, input),
    onSuccess: (_, vars) => {
      void qc.invalidateQueries({ queryKey: instanceKeys.one(appId, vars.id) });
      void qc.invalidateQueries({ queryKey: ["app-instances", appId] });
    },
  });
}

export function useAttachInstancePointer(appId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: AttachAppInstancePointerInput }) =>
      api.post<AppInstanceRecord>(`/apps/${appId}/instances/${id}/attach`, input),
    onSuccess: (_, vars) => {
      void qc.invalidateQueries({ queryKey: instanceKeys.one(appId, vars.id) });
    },
  });
}

/** What deleting the record would delete with it, and what stays. Rights change, so it is asked anew each time. */
export function useInstanceDeletionPreview(appId: string, instanceId: string, cascade: "none" | "all", enabled: boolean) {
  return useQuery<AppDeletionPreview>({
    queryKey: ["app-deletion-preview", appId, instanceId, cascade],
    queryFn: () => api.get<AppDeletionPreview>(`/apps/${appId}/instances/${instanceId}/deletion-preview?cascadePrimitives=${cascade}`),
    enabled,
    staleTime: 0,
    gcTime: 0,
  });
}

export function useDeleteInstance(appId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, cascadePrimitives }: { id: string; cascadePrimitives?: "none" | "all" }) =>
      api.delete<AppDeleteResult>(
        `/apps/${appId}/instances/${id}?cascadePrimitives=${cascadePrimitives ?? "none"}`,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["app-instances", appId] });
    },
  });
}

"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type {
  App,
  AppComponent,
  AppWire,
  CreateAppComponentInput,
  CreateWireInput,
  UpdateAppComponentInput,
  UpdateWireInput,
} from "@axon/shared-types";
import { appsKeys } from "./useApps";

export type AppDetail = {
  app: App;
  canEdit: boolean;
  components: AppComponent[];
  wires: AppWire[];
};

export function useAppBuilder(appId: string) {
  return useQuery<AppDetail>({
    queryKey: appsKeys.one(appId),
    queryFn: () => api.get<AppDetail>(`/apps/${appId}`),
    enabled: Boolean(appId),
    staleTime: 10_000,
  });
}

// ─── Components ────────────────────────────────────────────────────────────

export function useAddComponent(appId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateAppComponentInput) =>
      api.post<AppComponent>(`/apps/${appId}/components`, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: appsKeys.one(appId) });
    },
  });
}

export function useUpdateComponent(appId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateAppComponentInput }) =>
      api.patch<AppComponent>(`/apps/${appId}/components/${id}`, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: appsKeys.one(appId) });
    },
  });
}

export function useDeleteComponent(appId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api.delete<{ id: string }>(`/apps/${appId}/components/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: appsKeys.one(appId) });
    },
  });
}

export function useReorderComponents(appId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (items: Array<{ id: string; sortOrder: number }>) =>
      api.post<{ count: number }>(`/apps/${appId}/components:reorder`, { items }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: appsKeys.one(appId) });
    },
  });
}

// ─── Wires ─────────────────────────────────────────────────────────────────

export function useCreateWire(appId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateWireInput) =>
      api.post<AppWire>(`/apps/${appId}/wires`, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: appsKeys.one(appId) });
    },
  });
}

export function useUpdateWire(appId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string; input: UpdateWireInput }) =>
      api.patch<AppWire>(`/apps/${appId}/wires/${id}`, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: appsKeys.one(appId) });
    },
  });
}

export function useDeleteWire(appId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) =>
      api.delete<{ id: string }>(`/apps/${appId}/wires/${id}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: appsKeys.one(appId) });
    },
  });
}

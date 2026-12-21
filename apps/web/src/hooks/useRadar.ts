"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type {
  RadarResponse,
  RadarToggleInput,
  RadarFilterPresetDTO,
  CreateRadarPresetInput,
} from "@axon/shared-types";

export const radarKeys = {
  data: (workspaceId: string, weekStart?: string) =>
    ["radar", workspaceId, weekStart] as const,
  presets: (workspaceId: string) => ["radarPresets", workspaceId] as const,
};

export function useRadarData(
  workspaceId: string | undefined,
  weekStart?: string,
) {
  const params = new URLSearchParams();
  if (weekStart) params.set("weekStart", weekStart);
  const qs = params.toString();

  return useQuery({
    queryKey: radarKeys.data(workspaceId ?? "", weekStart),
    queryFn: () =>
      api.get<RadarResponse>(
        `/workspaces/${workspaceId}/radar${qs ? `?${qs}` : ""}`,
      ),
    enabled: !!workspaceId,
  });
}

export function useToggleCompletion(workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: RadarToggleInput) =>
      api.post(`/workspaces/${workspaceId}/radar/toggle`, input),
    onSuccess: () =>
      void qc.invalidateQueries({ queryKey: ["radar", workspaceId] }),
  });
}

export function useRadarPresets(workspaceId: string | undefined) {
  return useQuery({
    queryKey: radarKeys.presets(workspaceId ?? ""),
    queryFn: () =>
      api.get<RadarFilterPresetDTO[]>(
        `/workspaces/${workspaceId}/radar/presets`,
      ),
    enabled: !!workspaceId,
  });
}

export function useCreateRadarPreset(workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateRadarPresetInput) =>
      api.post<RadarFilterPresetDTO>(
        `/workspaces/${workspaceId}/radar/presets`,
        input,
      ),
    onSuccess: () =>
      void qc.invalidateQueries({
        queryKey: radarKeys.presets(workspaceId ?? ""),
      }),
  });
}

export function useDeleteRadarPreset(workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (presetId: string) =>
      api.delete(`/workspaces/${workspaceId}/radar/presets/${presetId}`),
    onSuccess: () =>
      void qc.invalidateQueries({
        queryKey: radarKeys.presets(workspaceId ?? ""),
      }),
  });
}

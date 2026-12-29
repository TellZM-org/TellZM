"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { qk } from "../lib/queryKeys";
import { useMyCapabilities, useReach } from "./useCapabilities";
import { useMe } from "./useWorkspace";
import type {
  RoutineDTO,
  RoutineListDTO,
  RoutineRunDTO,
  CreateRoutineInput,
  UpdateRoutineInput,
  CreateRoutineTaskInput,
  UpdateRoutineTaskInput,
  CompleteRoutineTaskInput,
} from "@axon/shared-types";

export function useRoutines(workspaceId: string | undefined) {
  return useQuery({
    queryKey: qk.routines(workspaceId ?? ""),
    queryFn: () => api.get<RoutineListDTO[]>(`/workspaces/${workspaceId}/routines`),
    enabled: !!workspaceId,
  });
}

export function useRoutine(routineId: string | undefined) {
  return useQuery({
    queryKey: qk.routine(routineId ?? ""),
    queryFn: () => api.get<RoutineDTO>(`/routines/${routineId}`),
    enabled: !!routineId,
  });
}

export type RoutineMetricsData = {
  tasks: Array<{
    taskId: string;
    taskTitle: string;
    taskType: string;
    taskCreatedAt: string;
    runCount: number;
    submittedCount: number;
    missedCount: number;
    completionRate: number;
    missedRate: number;
    statusBreakdown: Record<string, number>;
    metrics: Record<
      string,
      {
        type: string;
        values?: number[];
        avg?: number;
        min?: number;
        max?: number;
        count?: number;
      }
    >;
    timeline: Array<{
      runId: string;
      date: string;
      status: string;
      data: Record<string, unknown> | null;
    }>;
  }>;
};

export function useRoutineMetrics(routineId: string | undefined, range: string) {
  return useQuery({
    queryKey: qk.routineMetrics(routineId ?? "", range),
    queryFn: () =>
      api.get<RoutineMetricsData>(`/routines/${routineId}/metrics?range=${range}`),
    enabled: !!routineId,
  });
}

export function useRoutineRuns(routineId: string | undefined) {
  return useQuery({
    queryKey: qk.routineRuns(routineId ?? ""),
    queryFn: () => api.get<RoutineRunDTO[]>(`/routines/${routineId}/runs`),
    enabled: !!routineId,
  });
}

export function useCreateRoutine(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateRoutineInput) =>
      api.post<RoutineDTO>(`/workspaces/${workspaceId}/routines`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.routines(workspaceId) });
    },
  });
}

export function useUpdateRoutine(routineId: string, workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: UpdateRoutineInput) =>
      api.patch<RoutineDTO>(`/routines/${routineId}`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.routine(routineId) });
      void qc.invalidateQueries({ queryKey: qk.routines(workspaceId) });
    },
  });
}

export function useDeleteRoutine(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (routineId: string) =>
      api.delete(`/routines/${routineId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.routines(workspaceId) });
    },
  });
}

export function useAddRoutineTask(routineId: string, workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateRoutineTaskInput) =>
      api.post(`/routines/${routineId}/tasks`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.routine(routineId) });
      void qc.invalidateQueries({ queryKey: qk.routines(workspaceId) });
    },
  });
}

export function useUpdateRoutineTask(routineId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ taskId, data }: { taskId: string; data: UpdateRoutineTaskInput }) =>
      api.patch(`/routines/${routineId}/tasks/${taskId}`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.routine(routineId) });
    },
  });
}

export function useDeleteRoutineTask(routineId: string, workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (taskId: string) =>
      api.delete(`/routines/${routineId}/tasks/${taskId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.routine(routineId) });
      void qc.invalidateQueries({ queryKey: qk.routines(workspaceId) });
    },
  });
}

export function useInviteParticipant(routineId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { userId: string; role?: "OWNER" | "MEMBER" }) =>
      api.post(`/routines/${routineId}/participants`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.routine(routineId) });
    },
  });
}

export function useRemoveParticipant(routineId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (participantId: string) =>
      api.delete(`/routines/${routineId}/participants/${participantId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.routine(routineId) });
    },
  });
}

export function useStartRun(routineId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<RoutineRunDTO>(`/routines/${routineId}/runs`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.routineRuns(routineId) });
      void qc.invalidateQueries({ queryKey: qk.routine(routineId) });
    },
  });
}

export function useToggleRunTask(routineId: string, runId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      runTaskId,
      completed,
      completionData,
      completionStatus,
    }: {
      runTaskId: string;
      completed: boolean;
      completionData?: Record<string, unknown>;
      completionStatus?: string;
    }) =>
      api.patch(`/routines/${routineId}/runs/${runId}/tasks/${runTaskId}`, {
        completed,
        completionData,
        completionStatus,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.routineRuns(routineId) });
    },
  });
}

export function useCompleteRunTask(routineId: string, runId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      runTaskId,
      completed,
      completionData,
      completionStatus,
    }: {
      runTaskId: string;
      completed: boolean;
      completionData?: Record<string, unknown>;
      completionStatus?: string;
    }) =>
      api.patch(`/routines/${routineId}/runs/${runId}/tasks/${runTaskId}`, {
        completed,
        completionData,
        completionStatus,
      }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.routineRuns(routineId) });
    },
  });
}

export function useDeleteRoutineRun(routineId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (runId: string) =>
      api.delete(`/routines/${routineId}/runs/${runId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.routineRuns(routineId) });
      void qc.invalidateQueries({ queryKey: qk.routine(routineId) });
    },
  });
}

export function useDeleteRunStep(routineId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ runId, runTaskId }: { runId: string; runTaskId: string }) =>
      api.delete(`/routines/${routineId}/runs/${runId}/tasks/${runTaskId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.routineRuns(routineId) });
    },
  });
}

export function useReorderRoutineTasks(routineId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (items: Array<{ id: string; parentId: string | null }>) =>
      api.post(`/routines/${routineId}/tasks/reorder`, { items }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.routine(routineId) });
    },
  });
}

export function useAddDependency(routineId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ taskId, dependsOnId }: { taskId: string; dependsOnId: string }) =>
      api.post(`/routines/${routineId}/tasks/${taskId}/dependencies`, { dependsOnId }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.routine(routineId) });
    },
  });
}

export function useRemoveDependency(routineId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ taskId, dependsOnId }: { taskId: string; dependsOnId: string }) =>
      api.delete(`/routines/${routineId}/tasks/${taskId}/dependencies/${dependsOnId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: qk.routine(routineId) });
    },
  });
}

/** Why this person may not finish a step that `assigneeId` holds, as the server decides it (toggleRunTask); undefined when they may. */
export function useStepRefusal(workspaceId: string | undefined, creatorId: string | undefined): (assigneeId: string | null | undefined) => string | undefined {
  const { data: me } = useMe();
  const { isSuccess, hasCapability } = useMyCapabilities(workspaceId);
  const manages = useReach(workspaceId, "manage_routines", "routines")(creatorId) === undefined;
  return (assigneeId) => {
    if (isSuccess && !hasCapability("manage_routines")) return "Your role does not include finishing steps of routines.";
    if (!assigneeId || me === undefined || assigneeId === me.id || manages) return undefined;
    return "Only the person it is assigned to, or somebody who manages this routine, can finish this step.";
  };
}

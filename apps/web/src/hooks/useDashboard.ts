"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { qk } from "../lib/queryKeys";
import type { DashboardSummaryDTO, DashboardTaskDTO } from "@axon/shared-types";

export function useDashboard(workspaceId?: string) {
  const path = workspaceId ? `/dashboard?workspaceId=${workspaceId}` : "/dashboard";
  return useQuery({
    queryKey: workspaceId ? [...qk.dashboard(), workspaceId] : qk.dashboard(),
    queryFn: () => api.get<DashboardSummaryDTO>(path),
  });
}

type TaskListParams = {
  group?: "overdue" | "today" | "upcoming" | "all";
  workspaceId?: string;
  projectId?: string;
  priority?: string;
  search?: string;
  page?: number;
  limit?: number;
};

export function useTaskList(params: TaskListParams = {}) {
  const searchParams = new URLSearchParams();
  if (params.group) searchParams.set("group", params.group);
  if (params.workspaceId) searchParams.set("workspaceId", params.workspaceId);
  if (params.projectId) searchParams.set("projectId", params.projectId);
  if (params.priority) searchParams.set("priority", params.priority);
  if (params.search) searchParams.set("search", params.search);
  if (params.page) searchParams.set("page", String(params.page));
  if (params.limit) searchParams.set("limit", String(params.limit));

  const qs = searchParams.toString();
  const path = qs ? `/dashboard/tasks?${qs}` : "/dashboard/tasks";

  return useQuery({
    queryKey: qk.taskList(params as Record<string, unknown>),
    queryFn: () => api.get<DashboardTaskDTO[]>(path),
  });
}

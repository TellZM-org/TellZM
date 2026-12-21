"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { apiPath } from "../lib/api-path";
import { qk } from "../lib/queryKeys";

/** One status a project's workflow steps may use (GET /projects/:id/statuses, R14). */
export type ProjectStatus = {
  value: string;
  label: string;
  /** True for the app's standard statuses; false for a value only some tasks carry. */
  standard: boolean;
  taskCount: number;
};

/** The statuses valid for a project (spec 080 T046). Disabled until a project is known. */
export function useProjectStatuses(projectId: string | undefined) {
  return useQuery({
    queryKey: qk.projectStatuses(projectId ?? ""),
    queryFn: () => api.get<ProjectStatus[]>(apiPath`/projects/${projectId}/statuses`),
    enabled: !!projectId,
  });
}

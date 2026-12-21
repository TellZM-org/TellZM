"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { apiPath } from "../lib/api-path";
import { qk } from "../lib/queryKeys";

export type ProjectSection = {
  id: string;
  name: string;
  color: string | null;
  sortOrder: number;
  parentSectionId: string | null;
  isMilestone: boolean;
  _count: { tasks: number };
};

/** The sections of a project (spec 080 T046). Disabled until a project is known. */
export function useSections(projectId: string | undefined) {
  return useQuery({
    queryKey: qk.sections(projectId ?? ""),
    queryFn: () => api.get<ProjectSection[]>(apiPath`/projects/${projectId}/sections`),
    enabled: !!projectId,
  });
}

"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type { MyWorkResponse, MyWorkFilters } from "@axon/shared-types";

export function useMyWork(filters: MyWorkFilters) {
  const params = new URLSearchParams();
  if (filters.type && filters.type !== "all") params.set("type", filters.type);
  if (filters.workspaceId) params.set("workspaceId", filters.workspaceId);
  if (filters.status) params.set("status", filters.status);
  if (filters.priority) params.set("priority", filters.priority);
  if (filters.dueDateFrom) params.set("dueDateFrom", filters.dueDateFrom);
  if (filters.dueDateTo) params.set("dueDateTo", filters.dueDateTo);
  if (filters.sort) params.set("sort", filters.sort);
  if (filters.limit) params.set("limit", String(filters.limit));
  if (filters.offset) params.set("offset", String(filters.offset));

  const qs = params.toString();
  return useQuery({
    queryKey: ["myWork", filters],
    queryFn: () => api.get<MyWorkResponse>(`/my-work${qs ? `?${qs}` : ""}`),
  });
}

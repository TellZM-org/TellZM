"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { workflowV2 } from "@axon/shared-types";
import { api } from "../lib/api-client";
import { apiPath } from "../lib/api-path";
import { qk } from "../lib/queryKeys";

// The run history reads (spec 080, T068; contracts/api.md "Runs and tests"). The list is paged, so
// it keeps the previous page on screen while the next one loads. A cancel changes one run's
// status, so it refreshes that run and every list of the workflow.

export type RunListItem = workflowV2.RunListItem;
export type RunDetailView = workflowV2.RunDetail;
export type RunStatus = workflowV2.RunStatus;

export const DEFAULT_PAGE_SIZE = 25;

export type RunFilters = {
  ruleId: string | null;
  statuses: RunStatus[];
  /** `YYYY-MM-DD` in the viewer's time zone: the first day to include. Sent as the day's start. */
  from: string | null;
  /** `YYYY-MM-DD` in the viewer's time zone: the last day to include. Sent as the day's end. */
  to: string | null;
  page: number;
  pageSize: number;
};

export type RunPage = {
  items: RunListItem[];
  meta: { page: number; pageSize: number; total: number };
};

/** The first instant of a local day (`YYYY-MM-DD`), as a full ISO string. */
export function startOfLocalDayIso(day: string): string {
  return new Date(`${day}T00:00:00.000`).toISOString();
}

/** The last instant of a local day (`YYYY-MM-DD`), as a full ISO string, so the whole day is included. */
export function endOfLocalDayIso(day: string): string {
  return new Date(`${day}T23:59:59.999`).toISOString();
}

/** The request path for one page of runs. Repeated `status` parameters carry several outcomes. */
export function runsPath(workflowId: string, filters: RunFilters): string {
  const query = new URLSearchParams();
  if (filters.ruleId !== null) query.set("ruleId", filters.ruleId);
  for (const status of filters.statuses) query.append("status", status);
  if (filters.from !== null) query.set("from", startOfLocalDayIso(filters.from));
  if (filters.to !== null) query.set("to", endOfLocalDayIso(filters.to));
  query.set("page", String(filters.page));
  query.set("pageSize", String(filters.pageSize));
  return `${apiPath`/workflows/${workflowId}/runs`}?${query.toString()}`;
}

export function useWorkflowRuns(workflowId: string, filters: RunFilters) {
  return useQuery({
    queryKey: qk.workflowRuns(workflowId, { ...filters }),
    queryFn: async (): Promise<RunPage> => {
      const { data, meta } = await api.getWithMeta<RunListItem[]>(runsPath(workflowId, filters));
      return {
        items: data,
        meta: {
          page: meta.page ?? filters.page,
          pageSize: meta.pageSize ?? filters.pageSize,
          total: meta.total ?? data.length,
        },
      };
    },
    enabled: workflowId !== "",
    placeholderData: keepPreviousData,
  });
}

export function useWorkflowRun(runId: string) {
  return useQuery({
    queryKey: qk.workflowRun(runId),
    queryFn: () => api.get<RunDetailView>(apiPath`/workflow-runs/${runId}`),
    enabled: runId !== "",
  });
}

/**
 * Cancels a waiting run (`POST /workflows/:id/runs/:runId/cancel`). The server answers 409
 * `RUN_NOT_WAITING` when the run has already moved on; the run view shows that answer where it
 * sits (from `error`), so this hook does not toast it.
 */
export function useCancelRun() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ workflowId, runId }: { workflowId: string; runId: string }) =>
      api.post<RunDetailView>(apiPath`/workflows/${workflowId}/runs/${runId}/cancel`),
    onSuccess: (_run, { workflowId, runId }) => {
      void qc.invalidateQueries({ queryKey: qk.workflowRun(runId) });
      void qc.invalidateQueries({ queryKey: ["workflowRuns", workflowId] });
      // The rule summary's last run lives on the workflow detail, so that refreshes too.
      void qc.invalidateQueries({ queryKey: qk.workflow(workflowId) });
    },
  });
}

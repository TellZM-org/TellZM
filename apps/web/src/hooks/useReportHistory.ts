"use client";

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { REPORT_SNAPSHOT_YEARS } from "@axon/shared-types";
import type {
  PutReportScheduleInput,
  ReportScheduleState,
  ReportSnapshotDay,
  ReportSnapshotDaySummary,
  ReportTileHistory,
} from "@axon/shared-types";
import { api } from "../lib/api-client";
import { qk } from "../lib/queryKeys";

// The saved figures of a report (spec 084). `useReportSocketEvents` reads them again after a change by somebody else.

const DAYS_PER_PAGE = 30;

export function useReportSchedule(reportId: string | undefined) {
  return useQuery({
    queryKey: qk.reportSchedule(reportId ?? ""),
    queryFn: () => api.get<ReportScheduleState>(`/reports/${reportId}/schedule`),
    enabled: !!reportId,
  });
}

/** Turns saving on, changes it, or goes on after a pause. */
export function useSetReportSchedule(reportId: string) {
  return useScheduleChange(
    reportId,
    (input: PutReportScheduleInput) => api.put<ReportScheduleState>(`/reports/${reportId}/schedule`, input),
    // Turning on is not shown early: the plan can refuse it, and only the server knows the first times.
    (before, input) => (before.on ? { ...before, ...input } : before),
  );
}

export function useStopReportSchedule(reportId: string) {
  return useScheduleChange(
    reportId,
    () => api.delete<ReportScheduleState>(`/reports/${reportId}/schedule`),
    (): ReportScheduleState => ({ on: false, keptForYears: REPORT_SNAPSHOT_YEARS }),
  );
}

function useScheduleChange<TInput>(
  reportId: string,
  send: (input: TInput) => Promise<ReportScheduleState>,
  expected: (before: ReportScheduleState, input: TInput) => ReportScheduleState,
) {
  const qc = useQueryClient();
  const key = qk.reportSchedule(reportId);
  return useMutation({
    mutationFn: send,
    onMutate: async (input: TInput) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<ReportScheduleState>(key);
      if (before) qc.setQueryData(key, expected(before, input));
      return { before };
    },
    onError: (_err, _input, context) => {
      if (context?.before) qc.setQueryData(key, context.before);
    },
    onSuccess: (state) => qc.setQueryData(key, state),
    onSettled: () => qc.invalidateQueries({ queryKey: qk.reportHistory(reportId) }),
  });
}

export function useSaveReportNow(reportId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (timeZone: string) => api.post<{ day: string }>(`/reports/${reportId}/snapshots`, { timeZone }),
    onSuccess: () => qc.invalidateQueries({ queryKey: qk.reportHistory(reportId) }),
  });
}

/** The saved days, newest first, page by page. */
export function useReportDays(reportId: string) {
  return useInfiniteQuery({
    queryKey: qk.reportDays(reportId),
    queryFn: ({ pageParam }) => {
      const before = pageParam ? `&before=${pageParam}` : "";
      return api.get<ReportSnapshotDaySummary[]>(`/reports/${reportId}/snapshots?limit=${DAYS_PER_PAGE}${before}`);
    },
    initialPageParam: "",
    getNextPageParam: (page) => (page.length === DAYS_PER_PAGE ? page.at(-1)?.day : undefined),
  });
}

export function useReportDay(reportId: string, day: string) {
  return useQuery({
    queryKey: qk.reportDay(reportId, day),
    queryFn: () => api.get<ReportSnapshotDay>(`/reports/${reportId}/snapshots/${encodeURIComponent(day)}`),
    retry: false,
  });
}

/** `from`: the first day of the period, or null for everything that is kept. */
export function useTileHistory(reportId: string, widgetId: string, from: string | null) {
  return useQuery({
    queryKey: qk.reportTileHistory(reportId, widgetId, from),
    queryFn: () => api.get<ReportTileHistory>(`/reports/${reportId}/history/${widgetId}${from ? `?from=${from}` : ""}`),
    placeholderData: (previous) => previous,
  });
}

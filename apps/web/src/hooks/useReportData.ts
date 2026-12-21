"use client";

import { useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ReportDataResponse, WidgetConfig } from "@axon/shared-types";
import { api } from "../lib/api-client";

type WidgetQueryInput = { widgetId: string; config: WidgetConfig };

export function useReportData(
  reportId: string | undefined,
  widgetConfigs: WidgetQueryInput[],
  drillDown?: { field: string; value: string } | null,
) {
  const configs = drillDown
    ? widgetConfigs.map((wc) => ({ ...wc, config: { ...wc.config, drillDown } }))
    : widgetConfigs;

  return useQuery({
    queryKey: ["reportData", reportId ?? "", configs],
    queryFn: () =>
      api.post<ReportDataResponse>(`/reports/${reportId}/data`, { widgetConfigs: configs }),
    enabled: !!reportId && widgetConfigs.length > 0,
    staleTime: 30_000,
  });
}

export function useRefreshReportData(reportId: string | undefined) {
  const qc = useQueryClient();
  return useCallback(() => {
    if (reportId) {
      void qc.invalidateQueries({ queryKey: ["reportData", reportId] });
    }
  }, [qc, reportId]);
}

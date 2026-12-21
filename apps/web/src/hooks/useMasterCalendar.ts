"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type {
  CalendarEntryKind,
  CalendarRangeResponse,
} from "@axon/shared-types";

export type UseMasterCalendarParams = {
  workspaceId: string;
  from: string; // YYYY-MM-DD
  to: string;
  sources?: CalendarEntryKind[];
  subCalendars?: string[];
  /** When true, only entities WITH a membership in the visible sub-calendar
   * set show. Default false: unlinked entities also show. */
  subCalendarsStrict?: boolean;
  projectId?: string;
  // Multi-select axis filters. Empty = no filter on the axis.
  userIds?: string[];
  teamIds?: string[];
  projectIds?: string[];
  bucketIds?: string[];
};

const sortedJoin = (xs: ReadonlyArray<string> | undefined): string =>
  xs && xs.length ? xs.slice().sort().join(",") : "";

export function useMasterCalendar(params: UseMasterCalendarParams) {
  const {
    workspaceId, from, to, sources, subCalendars, subCalendarsStrict, projectId,
    userIds, teamIds, projectIds, bucketIds,
  } = params;
  const search = new URLSearchParams({ from, to });
  if (sources && sources.length) search.set("sources", sources.join(","));
  if (subCalendars && subCalendars.length) search.set("subCalendars", subCalendars.join(","));
  if (subCalendarsStrict) search.set("subCalendarsStrict", "1");
  if (projectId) search.set("projectId", projectId);
  if (userIds && userIds.length) search.set("userIds", userIds.join(","));
  if (teamIds && teamIds.length) search.set("teamIds", teamIds.join(","));
  if (projectIds && projectIds.length) search.set("projectIds", projectIds.join(","));
  if (bucketIds && bucketIds.length) search.set("bucketIds", bucketIds.join(","));

  return useQuery<CalendarRangeResponse>({
    queryKey: [
      "calendar",
      workspaceId,
      from,
      to,
      projectId ?? null,
      sortedJoin(sources as ReadonlyArray<string>),
      sortedJoin(subCalendars),
      subCalendarsStrict ? "strict" : "loose",
      sortedJoin(userIds),
      sortedJoin(teamIds),
      sortedJoin(projectIds),
      sortedJoin(bucketIds),
    ],
    queryFn: () =>
      api.get<CalendarRangeResponse>(
        `/workspaces/${workspaceId}/calendar/range?${search.toString()}`,
      ),
    staleTime: 30_000,
    enabled: Boolean(workspaceId && from && to),
  });
}

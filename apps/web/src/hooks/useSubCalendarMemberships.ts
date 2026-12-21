"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type {
  SubCalendarEntityType,
  SubCalendarMembership,
  SubCalendarMembershipWithCalendar,
} from "@axon/shared-types";

const membershipKeys = {
  one: (entityType: SubCalendarEntityType, entityId: string) =>
    ["sub-calendar-memberships", entityType, entityId] as const,
};

export function useEntityCalendarMemberships(
  entityType: SubCalendarEntityType,
  entityId: string | null,
) {
  return useQuery<SubCalendarMembershipWithCalendar[]>({
    queryKey: membershipKeys.one(entityType, entityId ?? ""),
    queryFn: () =>
      api.get<SubCalendarMembershipWithCalendar[]>(
        `/calendar/memberships/${entityType}/${entityId}`,
      ),
    enabled: !!entityId,
    staleTime: 60_000,
  });
}

export function useSetEntityCalendarMemberships(
  entityType: SubCalendarEntityType,
  entityId: string,
) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (subCalendarIds: string[]) =>
      api.put<SubCalendarMembership[]>(
        `/calendar/memberships/${entityType}/${entityId}`,
        { subCalendarIds },
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: membershipKeys.one(entityType, entityId) });
      // The master calendar's filtering depends on this — invalidate any
      // open range queries so the filter reflects the new associations.
      void qc.invalidateQueries({ queryKey: ["calendar"] });
    },
  });
}

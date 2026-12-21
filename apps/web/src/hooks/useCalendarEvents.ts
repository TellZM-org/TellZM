"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type {
  CalendarEvent,
  CreateEventInput,
  DeleteEventInput,
  DeleteEventResult,
  UpdateEventInput,
  UpdateEventResult,
} from "@axon/shared-types";

export const calendarEventKeys = {
  bySubCalendar: (subCalendarId: string) => ["calendar-events", subCalendarId] as const,
};

export function useSubCalendarEvents(subCalendarId: string | null) {
  return useQuery<CalendarEvent[]>({
    queryKey: subCalendarId ? calendarEventKeys.bySubCalendar(subCalendarId) : ["calendar-events", "none"],
    queryFn: () => api.get<CalendarEvent[]>(`/sub-calendars/${subCalendarId}/events`),
    enabled: Boolean(subCalendarId),
    staleTime: 30_000,
  });
}

export function useCreateCalendarEvent(workspaceId: string, subCalendarId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (input: CreateEventInput) =>
      api.post<CalendarEvent>(`/sub-calendars/${subCalendarId}/events`, input),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: calendarEventKeys.bySubCalendar(subCalendarId) });
      void qc.invalidateQueries({ queryKey: ["calendar", workspaceId] });
    },
  });
}

export function useUpdateCalendarEvent(workspaceId: string, subCalendarId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: UpdateEventInput }) =>
      api.patch<UpdateEventResult>(`/calendar-events/${id}`, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: calendarEventKeys.bySubCalendar(subCalendarId) });
      void qc.invalidateQueries({ queryKey: ["calendar", workspaceId] });
    },
  });
}

export function useDeleteCalendarEvent(workspaceId: string, subCalendarId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, body }: { id: string; body: DeleteEventInput }) =>
      api.delete<DeleteEventResult>(`/calendar-events/${id}`, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: calendarEventKeys.bySubCalendar(subCalendarId) });
      void qc.invalidateQueries({ queryKey: ["calendar", workspaceId] });
    },
  });
}

export function useResetEventOverride(workspaceId: string, subCalendarId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, occurrenceDate }: { id: string; occurrenceDate: string }) =>
      api.post<{ id: string; occurrenceDate: string }>(
        `/calendar-events/${id}/overrides/${occurrenceDate}/reset`,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: calendarEventKeys.bySubCalendar(subCalendarId) });
      void qc.invalidateQueries({ queryKey: ["calendar", workspaceId] });
    },
  });
}

"use client";

import { todayDateISO } from "../../stores/calendar.store";
import { useEffect, useMemo, useState } from "react";
import type {
  CalendarEvent,
  RecurrenceScope,
  RecurrenceType,
  SubCalendarSummary,
} from "@axon/shared-types";
import { gregorianToHijri } from "@axon/shared-types";
import {
  useCreateCalendarEvent,
  useDeleteCalendarEvent,
  useUpdateCalendarEvent,
} from "../../hooks/useCalendarEvents";
import { HijriDatePicker } from "./HijriDatePicker";
import { RecurrenceScopeDialog } from "./RecurrenceScopeDialog";

/**
 * Create / edit / delete an event. Supports recurrence (NONE, GREGORIAN_YEARLY,
 * HIJRI_YEARLY) and the scope dialog on edit/delete of recurring events.
 *
 * Two modes:
 *   - "create": `existing` null, `subCalendar` required
 *   - "edit"  : `existing` set, `subCalendar` derived from event
 */
export function EventDialog({
  workspaceId,
  open,
  subCalendars,
  defaultSubCalendarId,
  defaultStartDate,
  existing,
  /** When editing an occurrence of a recurring event, the date of THAT occurrence (not the rule's anchor). */
  existingOccurrenceDate,
  onClose,
}: {
  workspaceId: string;
  open: boolean;
  subCalendars: SubCalendarSummary[];
  defaultSubCalendarId?: string | null;
  defaultStartDate?: string | null;
  existing: CalendarEvent | null;
  existingOccurrenceDate?: string | null;
  onClose: () => void;
}) {
  const isEdit = Boolean(existing);
  const [subCalendarId, setSubCalendarId] = useState<string>("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [allDay, setAllDay] = useState(true);
  const [startDate, setStartDate] = useState<string>("");
  const [endDate, setEndDate] = useState<string>("");
  const [startTime, setStartTime] = useState<string>("09:00");
  const [endTime, setEndTime] = useState<string>("10:00");
  const [recurrenceType, setRecurrenceType] = useState<RecurrenceType>("NONE");
  const [error, setError] = useState<string | null>(null);

  const [scopeDialog, setScopeDialog] = useState<"edit" | "delete" | null>(null);

  const create = useCreateCalendarEvent(workspaceId, subCalendarId);
  const update = useUpdateCalendarEvent(workspaceId, existing?.subCalendarId ?? subCalendarId);
  const remove = useDeleteCalendarEvent(workspaceId, existing?.subCalendarId ?? subCalendarId);

  // Hydrate form whenever opened
  useEffect(() => {
    if (!open) return;
    setError(null);
    setScopeDialog(null);
    if (existing) {
      setSubCalendarId(existing.subCalendarId);
      setTitle(existing.title);
      setDescription(existing.description ?? "");
      setAllDay(existing.allDay);
      setStartDate(existing.startDate);
      setEndDate(existing.endDate ?? "");
      setStartTime(existing.startTime ?? "09:00");
      setEndTime(existing.endTime ?? "10:00");
      setRecurrenceType(existing.recurrenceType);
    } else {
      setSubCalendarId(defaultSubCalendarId ?? subCalendars[0]?.id ?? "");
      setTitle("");
      setDescription("");
      setAllDay(true);
      setStartDate(defaultStartDate ?? todayDateISO());
      setEndDate("");
      setStartTime("09:00");
      setEndTime("10:00");
      setRecurrenceType("NONE");
    }
  }, [open, existing, defaultSubCalendarId, defaultStartDate, subCalendars]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const hijriPreview = useMemo(() => {
    if (recurrenceType !== "HIJRI_YEARLY" || !startDate) return null;
    try {
      const [y, m, d] = startDate.split("-").map((s) => parseInt(s, 10));
      if (!y || !m || !d) return null;
      const h = gregorianToHijri(new Date(Date.UTC(y, m - 1, d)));
      return `${h.day} / ${h.month} / ${h.year} AH`;
    } catch {
      return null;
    }
  }, [recurrenceType, startDate]);

  if (!open) return null;

  const isRecurring = recurrenceType !== "NONE";
  const occurrenceDate = existingOccurrenceDate ?? startDate;

  const handleSave = async () => {
    setError(null);
    if (!title.trim()) {
      setError("Title is required");
      return;
    }
    if (!subCalendarId) {
      setError("Pick a sub-calendar");
      return;
    }
    if (endDate && endDate < startDate) {
      setError("End date must be on or after the start date");
      return;
    }

    if (isEdit && existing) {
      // Recurring event → ask scope first
      if (existing.recurrenceType !== "NONE" && !scopeDialog) {
        setScopeDialog("edit");
        return;
      }
      // (scope is set by handleScopeConfirm when invoked through the dialog)
    }

    try {
      if (!isEdit) {
        await create.mutateAsync({
          title: title.trim(),
          description: description || null,
          startDate,
          endDate: endDate || null,
          allDay,
          startTime: allDay ? null : startTime,
          endTime: allDay ? null : endTime,
          recurrenceType,
        });
      } else {
        // Non-recurring edit
        await update.mutateAsync({
          id: existing!.id,
          body: {
            patch: {
              title: title.trim(),
              description: description || null,
              startDate,
              endDate: endDate || null,
              allDay,
              startTime: allDay ? null : startTime,
              endTime: allDay ? null : endTime,
              recurrenceType,
            },
          },
        });
      }
      onClose();
    } catch (e) {
      setError((e as Error).message ?? "Save failed");
    }
  };

  const handleScopeConfirm = async (scope: RecurrenceScope) => {
    if (!existing) return;
    setError(null);
    try {
      if (scopeDialog === "edit") {
        await update.mutateAsync({
          id: existing.id,
          body: {
            scope,
            ...(scope !== "all" ? { occurrenceDate } : {}),
            patch: {
              title: title.trim(),
              description: description || null,
              startDate,
              endDate: endDate || null,
              allDay,
              startTime: allDay ? null : startTime,
              endTime: allDay ? null : endTime,
              recurrenceType,
            },
          } as never,
        });
      } else if (scopeDialog === "delete") {
        await remove.mutateAsync({
          id: existing.id,
          body: scope === "all"
            ? { scope: "all" }
            : { scope, occurrenceDate },
        });
      }
      setScopeDialog(null);
      onClose();
    } catch (e) {
      setError((e as Error).message ?? "Action failed");
      setScopeDialog(null);
    }
  };

  const handleDelete = async () => {
    if (!existing) return;
    if (existing.recurrenceType !== "NONE") {
      setScopeDialog("delete");
      return;
    }
    setError(null);
    try {
      await remove.mutateAsync({ id: existing.id, body: {} as never });
      onClose();
    } catch (e) {
      setError((e as Error).message ?? "Delete failed");
    }
  };

  return (
    <>
      <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/50" onClick={onClose}>
        <div
          className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg shadow-xl w-full max-w-lg p-6 max-h-[90vh] overflow-auto"
          onClick={(e) => e.stopPropagation()}
        >
          <h3 className="text-lg font-semibold mb-4 text-[var(--color-text)]">
            {isEdit ? "Edit event" : "New event"}
          </h3>

          <div className="flex flex-col gap-3">
            {/* Sub-calendar picker (only for create) */}
            {!isEdit && (
              <div>
                <label className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">Sub-calendar</label>
                <select
                  value={subCalendarId}
                  onChange={(e) => setSubCalendarId(e.target.value)}
                  className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
                >
                  {subCalendars.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
              </div>
            )}

            <div>
              <label className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">Title</label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
                placeholder="Ramadan, Black Friday, …"
                maxLength={200}
              />
            </div>

            <div>
              <label className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">
                Description <span className="text-[var(--color-text-muted)]">(optional)</span>
              </label>
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={2}
                maxLength={5000}
                className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded resize-none"
              />
            </div>

            <div className="flex items-center gap-2">
              <input
                type="checkbox"
                id="ev-all-day"
                checked={allDay}
                onChange={(e) => setAllDay(e.target.checked)}
              />
              <label htmlFor="ev-all-day" className="text-sm text-[var(--color-text)]">All-day event</label>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">Start date</label>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
                />
              </div>
              <div>
                <label className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">
                  End date <span className="text-[var(--color-text-muted)]">(optional)</span>
                </label>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
                />
              </div>
            </div>

            {!allDay && (
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">Start time</label>
                  <input
                    type="time"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
                  />
                </div>
                <div>
                  <label className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">End time</label>
                  <input
                    type="time"
                    value={endTime}
                    onChange={(e) => setEndTime(e.target.value)}
                    className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
                  />
                </div>
              </div>
            )}

            <div>
              <label className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">Repeats</label>
              <select
                value={recurrenceType}
                onChange={(e) => setRecurrenceType(e.target.value as RecurrenceType)}
                className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
              >
                <option value="NONE">Doesn't repeat</option>
                <option value="GREGORIAN_YEARLY">Yearly (Gregorian — same date each year)</option>
                <option value="HIJRI_YEARLY">Yearly (Hijri — Ramadan, Eid, …)</option>
              </select>
              {recurrenceType === "HIJRI_YEARLY" && (
                <div className="mt-2 text-xs text-[var(--color-text-muted)]">
                  {hijriPreview
                    ? <>Hijri equivalent of {startDate}: <span className="font-mono text-[var(--color-text)]">{hijriPreview}</span></>
                    : "Pick a Gregorian start date in the supported range (1925-2100 CE)."}
                </div>
              )}
            </div>

            {recurrenceType === "HIJRI_YEARLY" && (
              <details className="text-sm">
                <summary className="cursor-pointer text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
                  Pick by Hijri date instead
                </summary>
                <div className="mt-2">
                  <HijriDatePicker
                    value={startDate}
                    onChange={(greg) => setStartDate(greg)}
                  />
                </div>
              </details>
            )}
          </div>

          {error && <div className="text-sm text-[var(--color-danger)] mt-3">{error}</div>}

          <div className="flex justify-between items-center mt-6">
            {isEdit ? (
              <button
                type="button"
                onClick={handleDelete}
                className="text-sm text-[var(--color-danger)] hover:underline"
              >
                Delete
              </button>
            ) : <span />}

            <div className="flex gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-sm rounded border border-[var(--color-border)] hover:bg-[var(--color-surface-2)]"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSave}
                disabled={!title.trim() || create.isPending || update.isPending}
                className="px-4 py-2 text-sm bg-[var(--color-accent)] text-white rounded hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
              >
                {isEdit ? "Save" : "Create"}
              </button>
            </div>
          </div>
        </div>
      </div>

      <RecurrenceScopeDialog
        open={scopeDialog !== null}
        title={existing?.title ?? title}
        occurrenceDate={occurrenceDate}
        mode={scopeDialog ?? "edit"}
        onConfirm={handleScopeConfirm}
        onCancel={() => setScopeDialog(null)}
      />
    </>
  );
}

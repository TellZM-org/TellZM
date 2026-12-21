"use client";

import { useEffect, useMemo, useState } from "react";
import { Calendar, ChevronDown, Loader2, X } from "lucide-react";
import type { SubCalendarEntityType } from "@axon/shared-types";
import {
  useEntityCalendarMemberships,
  useSetEntityCalendarMemberships,
} from "../../hooks/useSubCalendarMemberships";
import { useSubCalendars } from "../../hooks/useSubCalendars";

/**
 * Compact "linked calendars" surface for a Project / Process Instance / GTD
 * item. Lists the sub-calendars this entity is currently associated with as
 * coloured chips. Clicking an "Edit" button opens a drop-down where the user
 * can toggle calendars on/off (only the sub-calendars they can view show up).
 *
 * On save, the master calendar query cache is invalidated so the filter
 * picks up the change immediately.
 */
export function EntityCalendarLinker({
  workspaceId,
  entityType,
  entityId,
  canEdit,
  compact = false,
}: {
  workspaceId: string;
  entityType: SubCalendarEntityType;
  entityId: string;
  canEdit: boolean;
  compact?: boolean;
}) {
  const { data: memberships, isLoading: loadingMemberships } =
    useEntityCalendarMemberships(entityType, entityId);
  const { data: allSubCalendars, isLoading: loadingSubs } = useSubCalendars(workspaceId);
  const setMemberships = useSetEntityCalendarMemberships(entityType, entityId);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);

  // Hydrate draft from server state when opening
  useEffect(() => {
    if (editing && memberships) {
      setDraft(new Set(memberships.map((m) => m.subCalendarId)));
      setError(null);
    }
  }, [editing, memberships]);

  const linkedIds = useMemo(
    () => new Set((memberships ?? []).map((m) => m.subCalendarId)),
    [memberships],
  );

  const toggle = (id: string) => {
    setDraft((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const save = async () => {
    setError(null);
    try {
      await setMemberships.mutateAsync(Array.from(draft));
      setEditing(false);
    } catch (e) {
      setError((e as Error).message ?? "Failed to update");
    }
  };

  if (loadingMemberships) {
    return (
      <div className="flex items-center gap-2 text-xs text-[var(--color-text-muted)]">
        <Loader2 size={11} className="animate-spin" />
        Loading calendars…
      </div>
    );
  }

  return (
    <div className={compact ? "flex flex-wrap items-center gap-1.5" : "flex flex-col gap-2"}>
      {!compact && (
        <div className="flex items-center justify-between">
          <label className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">
            Calendars
          </label>
          {canEdit && !editing && (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="text-xs text-[var(--color-accent)] hover:underline"
            >
              Edit
            </button>
          )}
        </div>
      )}

      {/* Read-only chip list */}
      {!editing && (
        <div className="flex flex-wrap items-center gap-1.5">
          {(memberships ?? []).length === 0 ? (
            <span className="text-xs text-[var(--color-text-muted)] italic">
              {compact ? "No calendars" : "Not linked to any sub-calendars."}
            </span>
          ) : (
            (memberships ?? []).map((m) => (
              <span
                key={m.id}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs"
                style={{
                  backgroundColor: `${m.subCalendarColor}20`,
                  color: m.subCalendarColor,
                  border: `1px solid ${m.subCalendarColor}40`,
                }}
              >
                <Calendar size={10} />
                {m.subCalendarName}
              </span>
            ))
          )}
          {canEdit && compact && !editing && (
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="inline-flex items-center gap-1 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text)] underline-offset-2 hover:underline"
            >
              <ChevronDown size={11} />
              Edit
            </button>
          )}
        </div>
      )}

      {/* Editor */}
      {editing && (
        <div className="border border-[var(--color-border)] rounded p-2 bg-[var(--color-bg)] flex flex-col gap-1.5">
          {loadingSubs && (
            <div className="text-xs text-[var(--color-text-muted)]">Loading…</div>
          )}
          {!loadingSubs && (allSubCalendars ?? []).length === 0 && (
            <div className="text-xs text-[var(--color-text-muted)] italic">
              No sub-calendars in this workspace yet.
            </div>
          )}
          {!loadingSubs && (allSubCalendars ?? []).length > 0 && (
            <div className="max-h-60 overflow-y-auto flex flex-col gap-1">
              {(allSubCalendars ?? []).map((sc) => {
                const checked = draft.has(sc.id);
                return (
                  <label
                    key={sc.id}
                    className="flex items-center gap-2 px-1.5 py-1 rounded text-sm cursor-pointer hover:bg-[var(--color-surface-2)]"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggle(sc.id)}
                      className="shrink-0"
                    />
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: sc.color }}
                    />
                    <span className="truncate flex-1">{sc.name}</span>
                    {sc.scope === "PERSONAL" && (
                      <span className="text-[10px] text-[var(--color-text-muted)] uppercase">
                        Personal
                      </span>
                    )}
                    {sc.scope === "TEAMS_AND_USERS" && (
                      <span className="text-[10px] text-[var(--color-text-muted)] uppercase">
                        Restricted
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
          )}
          {error && (
            <div className="text-xs text-[var(--color-danger)]">{error}</div>
          )}
          <div className="flex justify-end gap-1.5 pt-1">
            <button
              type="button"
              onClick={() => {
                setEditing(false);
                setError(null);
              }}
              className="px-2.5 py-1 text-xs rounded border border-[var(--color-border)] hover:bg-[var(--color-surface-2)] inline-flex items-center gap-1"
            >
              <X size={11} />
              Cancel
            </button>
            <button
              type="button"
              onClick={save}
              disabled={setMemberships.isPending}
              className="px-2.5 py-1 text-xs rounded bg-[var(--color-accent)] text-white hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
            >
              {setMemberships.isPending ? "Saving…" : "Save"}
            </button>
          </div>
        </div>
      )}

      {/* Stats hint when read-only and not compact */}
      {!editing && !compact && linkedIds.size > 0 && (
        <p className="text-[11px] text-[var(--color-text-muted)]">
          Filtering the master calendar by these calendars will include this
          {entityType === "PROJECT" && " project and its tasks"}
          {entityType === "PROCESS_INSTANCE" && " process instance"}
          {entityType === "GTD_ITEM" && " GTD item"}
          {entityType === "ROUTINE" && " routine and all its runs"}.
        </p>
      )}
    </div>
  );
}

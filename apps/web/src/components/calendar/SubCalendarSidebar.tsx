"use client";

import { useState } from "react";
import { Plus, Pencil, Lock, Users, EyeOff, Focus } from "lucide-react";
import { useSubCalendars } from "../../hooks/useSubCalendars";
import { SubCalendarDialog } from "./SubCalendarDialog";
import type { SubCalendarSummary } from "@axon/shared-types";

/**
 * Left rail: list of sub-calendars with visibility toggles + create/edit
 * controls. The set of *visible* sub-calendars is owned by the parent (the
 * MasterCalendar) and threaded down so it can drive the calendar feed.
 */
export function SubCalendarSidebar({
  workspaceId,
  hiddenIds,
  strict = false,
  onToggleVisibility,
  onIsolate,
}: {
  workspaceId: string;
  hiddenIds: string[];
  /** When true, the parent is currently in "focus" mode — drives the icon
   * highlight on whichever calendar is the sole visible one. */
  strict?: boolean;
  onToggleVisibility: (id: string) => void;
  /** Hide all OTHER sub-calendars and show only the one passed. Click again
   * to restore. Filters out items not linked to any calendar too. */
  onIsolate?: (id: string) => void;
}) {
  const { data, isLoading } = useSubCalendars(workspaceId);
  const [editing, setEditing] = useState<SubCalendarSummary | null>(null);
  const [creating, setCreating] = useState(false);

  const totalCount = data?.length ?? 0;

  return (
    <aside className="w-60 shrink-0 flex flex-col border-r border-[var(--color-border)] bg-[var(--color-bg)]">
      <div className="flex items-center justify-between px-3 py-2.5 border-b border-[var(--color-border)]">
        <div className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">
          Sub-calendars
        </div>
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="p-1 rounded hover:bg-[var(--color-surface)] text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
          title="New sub-calendar"
        >
          <Plus size={14} />
        </button>
      </div>

      <div className="flex-1 overflow-auto py-1">
        {isLoading && (
          <div className="px-3 py-4 text-xs text-[var(--color-text-muted)]">Loading…</div>
        )}
        {!isLoading && (data?.length ?? 0) === 0 && (
          <div className="px-3 py-4 text-xs text-[var(--color-text-muted)]">
            No sub-calendars yet. Create one to overlay themed events on the master calendar.
          </div>
        )}
        {data?.map((sc) => {
          const hidden = hiddenIds.includes(sc.id);
          return (
            <div
              key={sc.id}
              className="group flex items-center gap-2 px-3 py-1.5 hover:bg-[var(--color-surface)]"
            >
              <button
                type="button"
                onClick={() => onToggleVisibility(sc.id)}
                className="flex items-center gap-2 flex-1 min-w-0 text-left"
                title={hidden ? "Show on calendar" : "Hide from calendar"}
              >
                <span
                  className={`inline-block w-3 h-3 rounded-sm flex-shrink-0 transition-opacity ${hidden ? "opacity-30" : ""}`}
                  style={{ backgroundColor: sc.color }}
                />
                <span className={`flex-1 truncate text-sm ${hidden ? "line-through opacity-50" : "text-[var(--color-text)]"}`}>
                  {sc.name}
                </span>
                <span className="text-[10px] text-[var(--color-text-muted)] shrink-0">
                  {sc.scope === "PERSONAL" ? <Lock size={10} /> : <Users size={10} />}
                </span>
                {hidden && <EyeOff size={10} className="text-[var(--color-text-muted)]" />}
              </button>

              {onIsolate && (() => {
                // "Focused on this" = strict mode AND this is the only visible calendar.
                // The Focus icon also stays visible after an isolate so the user can
                // un-focus with one click.
                const isFocusedOnThis =
                  strict &&
                  hiddenIds.length === totalCount - 1 &&
                  !hiddenIds.includes(sc.id);
                return (
                  <button
                    type="button"
                    onClick={() => onIsolate(sc.id)}
                    className={`p-1 rounded ${
                      isFocusedOnThis
                        ? "text-[var(--color-accent)] opacity-100"
                        : "opacity-0 group-hover:opacity-100 text-[var(--color-text-muted)] hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)]"
                    }`}
                    title={
                      isFocusedOnThis
                        ? "Exit focus — show everything again"
                        : "Focus: show only items linked to this calendar"
                    }
                  >
                    <Focus size={11} />
                  </button>
                );
              })()}

              {sc.canEdit && (
                <button
                  type="button"
                  onClick={() => setEditing(sc)}
                  className="opacity-0 group-hover:opacity-100 p-1 rounded text-[var(--color-text-muted)] hover:bg-[var(--color-surface-2)] hover:text-[var(--color-text)]"
                  title="Edit"
                >
                  <Pencil size={11} />
                </button>
              )}
            </div>
          );
        })}
      </div>

      <SubCalendarDialog
        workspaceId={workspaceId}
        open={creating || editing !== null}
        existing={editing}
        onClose={() => {
          setCreating(false);
          setEditing(null);
        }}
      />
    </aside>
  );
}

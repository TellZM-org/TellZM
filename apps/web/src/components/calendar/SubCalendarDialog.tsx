"use client";

import { useEffect, useState } from "react";
import type { SubCalendarScope, SubCalendarSummary } from "@axon/shared-types";
import {
  useCreateSubCalendar,
  useDeleteSubCalendar,
  useUpdateSubCalendar,
} from "../../hooks/useSubCalendars";
import { SubCalendarAccessPanel } from "./SubCalendarAccessPanel";

const PALETTE = [
  "#7C6FF7", "#FBBF24", "#34D399", "#FB923C", "#60A5FA",
  "#F87171", "#A78BFA", "#F472B6", "#10B981", "#EAB308",
];

/**
 * Create / edit a sub-calendar. Opens as a modal. Delete is gated by an
 * inline confirmation that warns about the events that will go with it.
 */
export function SubCalendarDialog({
  workspaceId,
  open,
  existing,
  onClose,
}: {
  workspaceId: string;
  open: boolean;
  /** When set, dialog is in edit mode for that sub-calendar. Otherwise create mode. */
  existing: SubCalendarSummary | null;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [color, setColor] = useState(PALETTE[0]!);
  const [scope, setScope] = useState<SubCalendarScope>("WORKSPACE");
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [confirmingScopeFlip, setConfirmingScopeFlip] = useState<SubCalendarScope | null>(null);
  const [error, setError] = useState<string | null>(null);

  const create = useCreateSubCalendar(workspaceId);
  const update = useUpdateSubCalendar(workspaceId);
  const remove = useDeleteSubCalendar(workspaceId);

  // Hydrate when opening in edit mode
  useEffect(() => {
    if (!open) return;
    if (existing) {
      setName(existing.name);
      setDescription(existing.description ?? "");
      setColor(existing.color);
      setScope(existing.scope);
    } else {
      setName("");
      setDescription("");
      setColor(PALETTE[0]!);
      setScope("WORKSPACE");
    }
    setError(null);
    setConfirmingDelete(false);
    setConfirmingScopeFlip(null);
  }, [open, existing]);

  if (!open) return null;

  const isEdit = Boolean(existing);
  const scopeChanged = isEdit && existing!.scope !== scope;

  const submit = async () => {
    setError(null);
    try {
      if (isEdit && existing) {
        // Confirm scope flip first (visibility change is a user-noticeable side effect)
        if (scopeChanged && confirmingScopeFlip === null) {
          setConfirmingScopeFlip(scope);
          return;
        }
        await update.mutateAsync({
          id: existing.id,
          input: { name, description: description || null, color, scope, isArchived: existing.isArchived },
        });
      } else {
        await create.mutateAsync({ name, description: description || null, color, scope });
      }
      onClose();
    } catch (e) {
      setError((e as Error).message ?? "Save failed");
    }
  };

  const doDelete = async () => {
    if (!existing) return;
    try {
      await remove.mutateAsync(existing.id);
      onClose();
    } catch (e) {
      setError((e as Error).message ?? "Delete failed");
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={onClose}>
      <div
        className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg shadow-xl w-full max-w-lg p-6 max-h-[90vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-lg font-semibold mb-4 text-[var(--color-text)]">
          {isEdit ? "Edit sub-calendar" : "New sub-calendar"}
        </h3>

        <div className="flex flex-col gap-3 mb-3">
          <div>
            <label className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">Name</label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
              placeholder="2026 Seasonality"
              maxLength={80}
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
              maxLength={500}
              className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded resize-none"
              placeholder="Ramadan, Eid, Black Friday, …"
            />
          </div>

          <div>
            <label className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">Theme colour</label>
            <div className="flex flex-wrap gap-2 mt-1">
              {PALETTE.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setColor(c)}
                  className={`w-8 h-8 rounded-full border-2 transition-transform ${
                    color === c ? "border-[var(--color-text)] scale-110" : "border-transparent"
                  }`}
                  style={{ backgroundColor: c }}
                  aria-label={`Colour ${c}`}
                />
              ))}
            </div>
          </div>

          <div>
            <label className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">Visibility</label>
            <div className="flex flex-col gap-2 mt-1">
              <button
                type="button"
                onClick={() => setScope("WORKSPACE")}
                className={`text-left px-3 py-2 text-sm rounded border ${
                  scope === "WORKSPACE"
                    ? "bg-[var(--color-accent)]/15 border-[var(--color-accent)] text-[var(--color-text)]"
                    : "border-[var(--color-border)] text-[var(--color-text-muted)] hover:bg-[var(--color-surface-2)]"
                }`}
              >
                <div className="font-medium">Workspace</div>
                <div className="text-xs opacity-80">Everyone in the workspace sees it</div>
              </button>
              <button
                type="button"
                onClick={() => setScope("TEAMS_AND_USERS")}
                className={`text-left px-3 py-2 text-sm rounded border ${
                  scope === "TEAMS_AND_USERS"
                    ? "bg-[var(--color-accent)]/15 border-[var(--color-accent)] text-[var(--color-text)]"
                    : "border-[var(--color-border)] text-[var(--color-text-muted)] hover:bg-[var(--color-surface-2)]"
                }`}
              >
                <div className="font-medium">Specific teams &amp; users</div>
                <div className="text-xs opacity-80">Only the people / teams you grant below</div>
              </button>
              <button
                type="button"
                onClick={() => setScope("PERSONAL")}
                className={`text-left px-3 py-2 text-sm rounded border ${
                  scope === "PERSONAL"
                    ? "bg-[var(--color-accent)]/15 border-[var(--color-accent)] text-[var(--color-text)]"
                    : "border-[var(--color-border)] text-[var(--color-text-muted)] hover:bg-[var(--color-surface-2)]"
                }`}
              >
                <div className="font-medium">Personal</div>
                <div className="text-xs opacity-80">Only you (admins can't see)</div>
              </button>
            </div>
          </div>

          {/* Access list — only when in edit mode AND saved scope is TEAMS_AND_USERS.
              Saving the new scope first, then editing grants, keeps the contract
              simple (grants only attach to a saved sub-calendar). */}
          {isEdit && existing && existing.scope === "TEAMS_AND_USERS" && (
            <SubCalendarAccessPanel
              workspaceId={workspaceId}
              subCalendarId={existing.id}
              canManage={existing.canEdit}
            />
          )}
          {isEdit && existing && existing.scope !== "TEAMS_AND_USERS" && scope === "TEAMS_AND_USERS" && (
            <div className="text-xs text-[var(--color-text-muted)] italic px-1">
              Save the new visibility, then grant teams &amp; users from this dialog.
            </div>
          )}
        </div>

        {error && (
          <div className="text-sm text-[var(--color-danger)] mb-3">{error}</div>
        )}

        {/* Scope-flip confirmation */}
        {confirmingScopeFlip && (
          <div className="mb-3 p-3 rounded border border-[var(--color-warning)] bg-[var(--color-warning)]/10 text-sm text-[var(--color-text)]">
            <div className="font-medium mb-1">
              {confirmingScopeFlip === "WORKSPACE"
                ? "Make this visible to the whole workspace?"
                : "Make this calendar private to you?"}
            </div>
            <div className="text-xs text-[var(--color-text-muted)] mb-2">
              {confirmingScopeFlip === "WORKSPACE"
                ? "Every workspace member will see this calendar and its events."
                : "Workspace members (including admins) will no longer see this calendar."}
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={submit}
                className="px-3 py-1 text-sm bg-[var(--color-accent)] text-white rounded hover:bg-[var(--color-accent-hover)]"
              >
                Yes, change visibility
              </button>
              <button
                type="button"
                onClick={() => setConfirmingScopeFlip(null)}
                className="px-3 py-1 text-sm rounded border border-[var(--color-border)]"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Delete confirmation */}
        {confirmingDelete && existing && (
          <div className="mb-3 p-3 rounded border border-[var(--color-danger)] bg-[var(--color-danger)]/10 text-sm text-[var(--color-text)]">
            <div className="font-medium mb-1">Delete this sub-calendar?</div>
            <div className="text-xs text-[var(--color-text-muted)] mb-2">
              {existing.eventCount > 0
                ? `${existing.eventCount} event${existing.eventCount === 1 ? "" : "s"} on this calendar will be removed.`
                : "This calendar has no events."}
              {" "}This cannot be undone.
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={doDelete}
                disabled={remove.isPending}
                className="px-3 py-1 text-sm bg-[var(--color-danger)] text-white rounded hover:opacity-90 disabled:opacity-50"
              >
                {remove.isPending ? "Deleting…" : `Delete${existing.eventCount > 0 ? ` ${existing.eventCount} event${existing.eventCount === 1 ? "" : "s"}` : ""}`}
              </button>
              <button
                type="button"
                onClick={() => setConfirmingDelete(false)}
                className="px-3 py-1 text-sm rounded border border-[var(--color-border)]"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        <div className="flex justify-between items-center mt-4">
          {isEdit && existing?.canEdit ? (
            <button
              type="button"
              onClick={() => setConfirmingDelete(true)}
              className="text-sm text-[var(--color-danger)] hover:underline"
            >
              Delete sub-calendar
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
              onClick={submit}
              disabled={!name.trim() || create.isPending || update.isPending}
              className="px-4 py-2 text-sm bg-[var(--color-accent)] text-white rounded hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
            >
              {isEdit ? "Save" : "Create"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

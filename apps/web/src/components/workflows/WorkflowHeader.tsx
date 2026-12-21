"use client";

import { useState, useRef, useEffect, type KeyboardEvent } from "react";
import { History, Save, Loader2, Copy, Trash2 } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { useVersionsStore } from "../../stores/versions.store";

// The workflow's header (spec 080, T052, T111, T112). It is controlled: the name and description
// are the page's draft, and this component keeps a buffer only while a field is being edited.
// Every control is driven by what the person may do (`permissions` on the workflow detail).

type WorkflowHeaderProps = {
  workflowId: string;
  name: string;
  description: string;
  isActive: boolean;
  canEdit: boolean;
  /** Delete shows only for a person who may delete (`permissions.canDelete`). */
  canDelete?: boolean;
  /** There are unsaved edits, so Save means something. */
  dirty: boolean;
  saving: boolean;
  /** Save is held back for a reason the page shows (`saveBlockedReason`), such as rules to convert first. */
  saveBlockedReason?: string | null;
  /** "Last edited by ‹name›, ‹relative time›". Hidden when the workflow has never been edited. */
  lastEditedBy?: string | null;
  lastEditedAt?: string | null;
  duplicating?: boolean;
  onNameChange: (name: string) => void;
  onDescriptionChange: (description: string) => void;
  onActiveChange: (active: boolean) => void;
  onSave: () => void;
  onDuplicate?: () => void;
  onDelete?: () => void;
};

export function WorkflowHeader({
  workflowId,
  name,
  description,
  isActive,
  canEdit,
  canDelete = false,
  dirty,
  saving,
  saveBlockedReason = null,
  lastEditedBy = null,
  lastEditedAt = null,
  duplicating = false,
  onNameChange,
  onDescriptionChange,
  onActiveChange,
  onSave,
  onDuplicate,
  onDelete,
}: WorkflowHeaderProps) {
  const openVersions = useVersionsStore((s) => s.open);
  // The buffers exist only while a field is open for editing; otherwise the props are shown.
  const [nameBuffer, setNameBuffer] = useState<string | null>(null);
  const [descBuffer, setDescBuffer] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const descRef = useRef<HTMLInputElement>(null);

  // Focus moves into a field when it opens for editing (a DOM effect, not data loading).
  const editingName = nameBuffer !== null;
  const editingDescription = descBuffer !== null;
  useEffect(() => {
    if (editingName && nameRef.current) {
      nameRef.current.focus();
      nameRef.current.select();
    }
  }, [editingName]);

  useEffect(() => {
    if (editingDescription && descRef.current) descRef.current.focus();
  }, [editingDescription]);

  const commitName = () => {
    const next = (nameBuffer ?? name).trim();
    setNameBuffer(null);
    if (next !== "" && next !== name) onNameChange(next);
  };

  const commitDescription = () => {
    const next = (descBuffer ?? description).trim();
    setDescBuffer(null);
    if (next !== description) onDescriptionChange(next);
  };

  const onFieldKey = (commit: () => void, cancel: () => void) => (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") commit();
    if (event.key === "Escape") cancel();
  };

  return (
    <div className="flex items-start justify-between gap-4 border-b border-border px-6 py-4">
      <div className="mr-4 min-w-0 flex-1">
        {nameBuffer !== null ? (
          <input
            ref={nameRef}
            aria-label="Workflow name"
            value={nameBuffer}
            onChange={(e) => setNameBuffer(e.target.value)}
            onBlur={commitName}
            onKeyDown={onFieldKey(commitName, () => setNameBuffer(null))}
            className="w-full border-b-2 border-accent bg-transparent text-lg font-semibold text-text outline-none"
          />
        ) : (
          <button
            type="button"
            onClick={() => canEdit && setNameBuffer(name)}
            disabled={!canEdit}
            className="text-left text-lg font-semibold text-text transition-colors enabled:hover:text-accent disabled:cursor-default"
          >
            {name}
          </button>
        )}

        {descBuffer !== null ? (
          <input
            ref={descRef}
            aria-label="Workflow description"
            value={descBuffer}
            onChange={(e) => setDescBuffer(e.target.value)}
            onBlur={commitDescription}
            onKeyDown={onFieldKey(commitDescription, () => setDescBuffer(null))}
            placeholder="Add a description..."
            className="mt-1 w-full border-b border-border bg-transparent text-sm text-text-muted outline-none focus:border-accent"
          />
        ) : (
          <button
            type="button"
            onClick={() => canEdit && setDescBuffer(description)}
            disabled={!canEdit}
            className="mt-1 block text-left text-sm text-text-muted transition-colors enabled:hover:text-text disabled:cursor-default"
          >
            {description !== "" ? description : canEdit ? "Add a description..." : ""}
          </button>
        )}

        {lastEditedAt !== null && (
          <p className="mt-1 text-xs text-text-muted">
            Last edited by {lastEditedBy ?? "someone"}, {formatDistanceToNow(new Date(lastEditedAt), { addSuffix: true })}
          </p>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-3">
        <div className="flex items-center gap-2">
          <span className="text-xs text-text-muted">{isActive ? "Active" : "Inactive"}</span>
          <button
            type="button"
            role="switch"
            aria-checked={isActive}
            aria-label="Workflow on"
            disabled={!canEdit}
            onClick={() => onActiveChange(!isActive)}
            className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
              isActive ? "bg-accent" : "bg-surface-2"
            }`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
                isActive ? "translate-x-4" : "translate-x-1"
              }`}
            />
          </button>
        </div>

        <button
          type="button"
          onClick={() => openVersions("WORKFLOW", workflowId)}
          title="Version history"
          aria-label="Open version history"
          className="flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm text-text-muted transition-colors hover:bg-surface-2 hover:text-text"
        >
          <History size={16} />
          History
        </button>

        {canEdit && onDuplicate !== undefined && (
          <button
            type="button"
            onClick={onDuplicate}
            disabled={duplicating}
            className="flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm text-text-muted transition-colors hover:bg-surface-2 hover:text-text disabled:opacity-50"
          >
            <Copy size={16} />
            Duplicate
          </button>
        )}

        {canDelete && onDelete !== undefined && (
          <button
            type="button"
            onClick={onDelete}
            className="flex items-center gap-2 rounded-md border border-danger/40 px-3 py-1.5 text-sm text-danger transition-colors hover:bg-danger/10"
          >
            <Trash2 size={16} />
            Delete
          </button>
        )}

        <button
          type="button"
          onClick={onSave}
          disabled={!canEdit || !dirty || saving || saveBlockedReason !== null}
          title={saveBlockedReason ?? undefined}
          className="flex items-center gap-2 rounded-md bg-accent px-4 py-1.5 text-sm font-medium text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
        >
          {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
          Save
        </button>
      </div>
    </div>
  );
}

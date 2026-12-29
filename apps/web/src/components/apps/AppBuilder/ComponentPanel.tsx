"use client";

import { useState } from "react";
import { Plus, Pencil, Trash2, ClipboardList, Folder, Workflow, Calendar, FileText, Zap } from "lucide-react";
import type { AppComponent, AppComponentKind } from "@axon/shared-types";
import { useDeleteComponent, useUpdateComponent } from "../../../hooks/useAppBuilder";
import { componentText, kindText } from "../../../lib/closed-app-parts";
import { errorText } from "../../../lib/api-client";
import { ComponentPicker } from "./ComponentPicker";

const KIND_ICON: Record<AppComponentKind, typeof Folder> = {
  FORM: ClipboardList,
  PROJECT: Folder,
  PROCESS: Workflow,
  SUB_CALENDAR: Calendar,
  WORKFLOW: Zap,
  PAGE: FileText,
};

export function ComponentPanel({
  appId,
  workspaceId,
  components,
  primaryActionComponentId,
  canEdit,
}: {
  appId: string;
  workspaceId: string;
  components: AppComponent[];
  primaryActionComponentId: string | null;
  canEdit: boolean;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState("");
  const updateComponent = useUpdateComponent(appId);
  const deleteComponent = useDeleteComponent(appId);

  const startEdit = (c: AppComponent) => {
    setEditingId(c.id);
    setEditLabel(c.label ?? "");
  };

  const saveEdit = () => {
    if (!editingId) return;
    updateComponent.mutate({ id: editingId, input: { label: editLabel.trim() || "Untitled" } });
    setEditingId(null);
  };
  const refusal = updateComponent.error ?? deleteComponent.error;

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--color-border)]">
        <h4 className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">Components ({components.length})</h4>
        {canEdit && (
          <button
            type="button"
            onClick={() => setPickerOpen(true)}
            className="flex items-center gap-1 text-xs px-2 py-1 rounded bg-[var(--color-accent)] text-white hover:bg-[var(--color-accent-hover)]"
          >
            <Plus size={12} />
            Add
          </button>
        )}
      </div>

      {refusal && <p role="alert" className="px-3 py-2 text-xs text-danger">{errorText(refusal, "That did not work. Try again.")}</p>}

      <div className="flex-1 overflow-auto">
        {components.length === 0 && (
          <div className="px-4 py-8 text-center text-sm text-[var(--color-text-muted)]">
            No components yet. Click "+ Add" to attach a form, project, process, or other primitive.
          </div>
        )}
        {components.map((c) => {
          const Icon = KIND_ICON[c.kind];
          const isPrimary = c.id === primaryActionComponentId;
          const editing = editingId === c.id;
          return (
            <div
              key={c.id}
              className="group flex items-center gap-2 px-3 py-2 border-b border-[var(--color-border)] hover:bg-[var(--color-surface)]"
            >
              <Icon size={14} className="text-[var(--color-text-muted)] shrink-0" />
              {editing ? (
                <input
                  autoFocus
                  type="text"
                  value={editLabel}
                  onChange={(e) => setEditLabel(e.target.value)}
                  onBlur={saveEdit}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") saveEdit();
                    if (e.key === "Escape") setEditingId(null);
                  }}
                  className="flex-1 px-2 py-0.5 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
                />
              ) : (
                <span className={`flex-1 truncate text-sm ${c.closed ? "text-text-muted" : ""}`}>{componentText(c)}</span>
              )}
              <span className="text-[10px] uppercase text-[var(--color-text-muted)]">{c.kind.replace("_", " ")}</span>
              {isPrimary && (
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--color-accent)]/15 text-[var(--color-accent)]">PRIMARY</span>
              )}
              {canEdit && !editing && (
                <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
                  {!c.closed && (
                    <button
                      type="button"
                      onClick={() => startEdit(c)}
                      className="p-1 rounded hover:bg-[var(--color-surface-2)] text-[var(--color-text-muted)]"
                      title="Rename"
                      aria-label={`Rename ${componentText(c)}`}
                    >
                      <Pencil size={11} />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      if (confirm(`Remove ${c.label === null ? "this component" : `"${c.label}"`} from this app? The ${kindText(c.kind)} itself is not deleted.`)) {
                        void deleteComponent.mutate(c.id);
                      }
                    }}
                    className="p-1 rounded hover:bg-[var(--color-danger)]/15 text-[var(--color-danger)]"
                    title="Remove"
                    aria-label={`Remove ${componentText(c)}`}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <ComponentPicker appId={appId} workspaceId={workspaceId} open={pickerOpen} onClose={() => setPickerOpen(false)} />
    </div>
  );
}

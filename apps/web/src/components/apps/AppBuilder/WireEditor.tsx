"use client";

import { useState } from "react";
import { Plus, Pencil, Trash2, Power, PowerOff, Sparkles } from "lucide-react";
import type { AppComponent, AppWire } from "@axon/shared-types";
import { useDeleteWire, useUpdateWire } from "../../../hooks/useAppBuilder";
import { errorText } from "../../../lib/api-client";
import { componentText } from "../../../lib/closed-app-parts";
import { WireDialog } from "./WireDialog";

export function WireEditor({
  appId,
  components,
  wires,
  canEdit,
}: {
  appId: string;
  components: AppComponent[];
  wires: AppWire[];
  canEdit: boolean;
}) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingWire, setEditingWire] = useState<AppWire | null>(null);

  const updateWire = useUpdateWire(appId);
  const deleteWire = useDeleteWire(appId);

  const componentLabel = (id: string | null) => {
    if (id === null) return "anything the app's creator may see";
    const component = components.find((c) => c.id === id);
    return component ? componentText(component) : "(unknown)";
  };

  const refusal = updateWire.error ?? deleteWire.error;
  const hasPrimaryAlready = wires.some((w) => w.isPrimaryActionWire);

  const openCreate = () => {
    setEditingWire(null);
    setDialogOpen(true);
  };
  const openEdit = (w: AppWire) => {
    setEditingWire(w);
    setDialogOpen(true);
  };

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-3 py-2 border-b border-[var(--color-border)]">
        <h4 className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">Wires ({wires.length})</h4>
        {canEdit && (
          <button
            type="button"
            onClick={openCreate}
            disabled={components.length === 0}
            className="flex items-center gap-1 text-xs px-2 py-1 rounded bg-[var(--color-accent)] text-white hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
            title={components.length === 0 ? "Add a component first" : "New wire"}
          >
            <Plus size={12} />
            Wire
          </button>
        )}
      </div>

      {refusal && <p role="alert" className="px-3 py-2 text-xs text-danger">{errorText(refusal, "That did not work. Try again.")}</p>}

      <div className="flex-1 overflow-auto">
        {wires.length === 0 && (
          <div className="px-4 py-8 text-center text-sm text-[var(--color-text-muted)]">
            No wires yet. Wires connect components — when X happens, do Y.
          </div>
        )}
        {wires.map((w) => (
          <div
            key={w.id}
            className={`group flex items-center gap-2 px-3 py-2 border-b border-[var(--color-border)] hover:bg-[var(--color-surface)] ${
              w.enabled ? "" : "opacity-50"
            }`}
          >
            <div className="flex-1 min-w-0">
              <div className="text-sm flex items-center gap-1.5 flex-wrap">
                <span className="text-[var(--color-text-muted)]">When</span>
                <span className="font-medium">{componentLabel(w.sourceComponentId)}</span>
                <span className="text-[var(--color-text-muted)]">→</span>
                <code className="text-xs px-1 py-0.5 rounded bg-[var(--color-surface-2)]">{w.sourceEvent}</code>
                <span className="text-[var(--color-text-muted)]">do</span>
                <code className="text-xs px-1 py-0.5 rounded bg-[var(--color-surface-2)]">{w.targetAction}</code>
                {w.targetComponentId && (
                  <>
                    <span className="text-[var(--color-text-muted)]">on</span>
                    <span className="font-medium">{componentLabel(w.targetComponentId)}</span>
                  </>
                )}
                {w.isPrimaryActionWire && (
                  <span className="flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded bg-[var(--color-accent)]/15 text-[var(--color-accent)]">
                    <Sparkles size={10} />
                    PRIMARY
                  </span>
                )}
              </div>
              {w.populatesInstancePointer && w.instancePointerField && (
                <div className="text-[11px] text-[var(--color-text-muted)] mt-0.5">
                  Writes resulting id → instance.{w.instancePointerField}
                </div>
              )}
              {w.closed && (
                <div className="text-[11px] text-text-muted mt-0.5">
                  It uses a project or page you cannot open, so you cannot change it.
                </div>
              )}
              {w.savedByName && <div className="text-[11px] text-text-muted mt-0.5">Last changed by {w.savedByName}</div>}
              {w.stopped && <div className="text-[11px] text-danger mt-0.5">Does not run: {w.stopped}.</div>}
            </div>

            {canEdit && (
              <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
                {!w.closed && (
                  <>
                    <button
                      type="button"
                      onClick={() => updateWire.mutate({ id: w.id, input: { enabled: !w.enabled } })}
                      className="p-1 rounded hover:bg-[var(--color-surface-2)] text-[var(--color-text-muted)]"
                      title={w.enabled ? "Disable" : "Enable"}
                    >
                      {w.enabled ? <Power size={11} /> : <PowerOff size={11} />}
                    </button>
                    <button
                      type="button"
                      onClick={() => openEdit(w)}
                      className="p-1 rounded hover:bg-[var(--color-surface-2)] text-[var(--color-text-muted)]"
                      title="Edit"
                    >
                      <Pencil size={11} />
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => {
                    if (confirm("Delete this wire?")) {
                      void deleteWire.mutate(w.id);
                    }
                  }}
                  className="p-1 rounded hover:bg-[var(--color-danger)]/15 text-[var(--color-danger)]"
                  title="Delete"
                >
                  <Trash2 size={11} />
                </button>
              </div>
            )}
          </div>
        ))}
      </div>

      <WireDialog
        appId={appId}
        components={components}
        open={dialogOpen}
        existing={editingWire}
        hasPrimaryAlready={hasPrimaryAlready}
        onClose={() => {
          setDialogOpen(false);
          setEditingWire(null);
        }}
      />
    </div>
  );
}

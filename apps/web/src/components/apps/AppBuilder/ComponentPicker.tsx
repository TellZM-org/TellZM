"use client";

import { useEffect, useState } from "react";
import { ClipboardList, Folder, Workflow, Calendar, FileText, Zap } from "lucide-react";
import type { AppComponentKind } from "@axon/shared-types";
import { api, errorText } from "../../../lib/api-client";
import { useAddComponent } from "../../../hooks/useAppBuilder";

type Primitive = { id: string; name: string };

const KINDS: Array<{ kind: AppComponentKind; label: string; icon: typeof Folder; endpoint: (wsId: string) => string }> = [
  { kind: "FORM", label: "Form", icon: ClipboardList, endpoint: (wsId) => `/workspaces/${wsId}/forms` },
  { kind: "PROJECT", label: "Project", icon: Folder, endpoint: (wsId) => `/workspaces/${wsId}/projects` },
  { kind: "PROCESS", label: "Process", icon: Workflow, endpoint: (wsId) => `/workspaces/${wsId}/form-process-templates` },
  { kind: "SUB_CALENDAR", label: "Calendar overlay", icon: Calendar, endpoint: (wsId) => `/workspaces/${wsId}/sub-calendars` },
  { kind: "WORKFLOW", label: "Workflow", icon: Zap, endpoint: (wsId) => `/workspaces/${wsId}/workflows` },
  { kind: "PAGE", label: "Page", icon: FileText, endpoint: (wsId) => `/workspaces/${wsId}/pages` },
];

/**
 * Pick an existing platform primitive to add as an AppComponent.
 * "Create new for this app" mode is deferred — for v1 the user must already
 * have the primitive (form / project / etc.) created globally.
 */
export function ComponentPicker({
  appId,
  workspaceId,
  open,
  onClose,
}: {
  appId: string;
  workspaceId: string;
  open: boolean;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<AppComponentKind>("FORM");
  const [primitives, setPrimitives] = useState<Primitive[]>([]);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Primitive | null>(null);
  const [label, setLabel] = useState("");
  const [listError, setListError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const addComponent = useAddComponent(appId);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSelected(null);
    setLabel("");
    setLoading(true);
    setListError(null);
    let isCurrent = true;
    const meta = KINDS.find((k) => k.kind === kind)!;
    api
      .get<unknown>(meta.endpoint(workspaceId))
      .then((res) => {
        // Accept various list shapes — workspace list endpoints return either an array or { items }
        const items = Array.isArray(res)
          ? (res as unknown[])
          : ((res as { items?: unknown[] }).items ?? []);
        const list = items
          .filter((it): it is Record<string, unknown> => typeof it === "object" && it !== null)
          .map((it) => ({
            id: it["id"] as string,
            name: (it["name"] ?? it["title"] ?? "Untitled") as string,
          }))
          .filter((p) => Boolean(p.id));
        if (isCurrent) setPrimitives(list);
      })
      .catch((e: unknown) => {
        if (!isCurrent) return;
        setPrimitives([]);
        setListError(errorText(e, "The list could not be loaded. Try again."));
      })
      .finally(() => {
        if (isCurrent) setLoading(false);
      });
    return () => {
      isCurrent = false;
    };
  }, [open, kind, workspaceId]);

  if (!open) return null;

  const submit = async () => {
    if (!selected) {
      setError("Pick a primitive");
      return;
    }
    setError(null);
    try {
      await addComponent.mutateAsync({
        kind,
        primitiveId: selected.id,
        label: label.trim() || selected.name,
      });
      onClose();
    } catch (e) {
      setError(errorText(e, "Add failed"));
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={onClose}>
      <div
        className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg shadow-xl w-full max-w-lg p-6 max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-lg font-semibold mb-4">Add component</h3>

        <div className="grid grid-cols-3 gap-2 mb-4">
          {KINDS.map((k) => {
            const Icon = k.icon;
            const active = kind === k.kind;
            return (
              <button
                key={k.kind}
                type="button"
                onClick={() => setKind(k.kind)}
                className={`flex flex-col items-center gap-1 p-3 rounded border ${
                  active
                    ? "border-[var(--color-accent)] bg-[var(--color-accent)]/10"
                    : "border-[var(--color-border)] hover:bg-[var(--color-surface-2)]"
                }`}
              >
                <Icon size={18} />
                <span className="text-xs">{k.label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex-1 overflow-auto border border-[var(--color-border)] rounded mb-3 min-h-[200px]">
          {loading && <div className="p-4 text-xs text-[var(--color-text-muted)]">Loading…</div>}
          {!loading && listError && <p role="alert" className="p-4 text-xs text-danger">{listError}</p>}
          {!loading && !listError && primitives.length === 0 && (
            <div className="p-4 text-xs text-[var(--color-text-muted)]">
              No {KINDS.find((k) => k.kind === kind)?.label.toLowerCase()}s in this workspace yet. Create one outside the app, then come back here.
            </div>
          )}
          {!loading &&
            primitives.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setSelected(p);
                  if (!label) setLabel(p.name);
                }}
                className={`w-full text-left px-3 py-2 text-sm border-b border-[var(--color-border)] last:border-b-0 hover:bg-[var(--color-surface-2)] ${
                  selected?.id === p.id ? "bg-[var(--color-accent)]/15" : ""
                }`}
              >
                {p.name}
              </button>
            ))}
        </div>

        {selected && (
          <div className="mb-3">
            <label className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">Label inside this app</label>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
              placeholder={selected.name}
            />
          </div>
        )}

        {error && <div role="alert" className="text-sm text-[var(--color-danger)] mb-2">{error}</div>}

        <div className="flex justify-end gap-2 mt-2">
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
            disabled={!selected || addComponent.isPending}
            className="px-4 py-2 text-sm bg-[var(--color-accent)] text-white rounded hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
          >
            {addComponent.isPending ? "Adding…" : "Add component"}
          </button>
        </div>
      </div>
    </div>
  );
}

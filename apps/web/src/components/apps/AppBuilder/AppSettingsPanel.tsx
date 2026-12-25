"use client";

import { useEffect, useState } from "react";
import type { App, AppComponent, AppEditScope, AppUseScope } from "@axon/shared-types";
import { useDeleteApp, useUpdateApp } from "../../../hooks/useApps";
import { useRouter } from "next/navigation";
import { useCompanySlug } from "../../../hooks/useCompanySlug";
import { componentText, keptText } from "../../../lib/closed-app-parts";
import { useToast } from "../../ui/Toast";

const PALETTE = [
  "#7C6FF7", "#FBBF24", "#34D399", "#FB923C", "#60A5FA",
  "#F87171", "#A78BFA", "#F472B6", "#10B981", "#EAB308",
];

export function AppSettingsPanel({
  app,
  components,
  workspaceSlug,
}: {
  app: App;
  components: AppComponent[];
  workspaceSlug: string;
}) {
  const companySlug = useCompanySlug();
  const [name, setName] = useState(app.name);
  const [description, setDescription] = useState(app.description ?? "");
  const [color, setColor] = useState(app.color);
  const [editScope, setEditScope] = useState<AppEditScope>(app.editScope);
  const [useScope, setUseScope] = useState<AppUseScope>(app.useScope);
  const [primaryActionComponentId, setPrimaryActionComponentId] = useState<string | null>(app.primaryActionComponentId);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteCascade, setDeleteCascade] = useState<"none" | "created-by-app" | "all">("none");
  const [error, setError] = useState<string | null>(null);

  const router = useRouter();
  const updateApp = useUpdateApp(app.workspaceId);
  const deleteApp = useDeleteApp(app.workspaceId);
  const { toast } = useToast();
  const closedCount = components.filter((c) => c.closed && (deleteCascade === "all" || c.createdByApp)).length;

  useEffect(() => {
    setName(app.name);
    setDescription(app.description ?? "");
    setColor(app.color);
    setEditScope(app.editScope);
    setUseScope(app.useScope);
    setPrimaryActionComponentId(app.primaryActionComponentId);
  }, [app]);

  const dirty =
    name !== app.name ||
    description !== (app.description ?? "") ||
    color !== app.color ||
    editScope !== app.editScope ||
    useScope !== app.useScope ||
    primaryActionComponentId !== app.primaryActionComponentId;

  const save = async () => {
    setError(null);
    try {
      await updateApp.mutateAsync({
        id: app.id,
        input: {
          name: name.trim(),
          description: description.trim() || null,
          color,
          editScope,
          useScope,
          primaryActionComponentId,
        },
      });
    } catch (e) {
      setError((e as Error).message ?? "Save failed");
    }
  };

  const doDelete = async () => {
    try {
      const deleted = await deleteApp.mutateAsync({ id: app.id, cascadePrimitives: deleteCascade });
      const kept = keptText(deleted.keptPrimitives, components);
      if (kept !== null) toast("info", `The app was deleted. ${kept}`);
      router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/apps`);
    } catch (e) {
      setError((e as Error).message ?? "Delete failed");
    }
  };

  return (
    <div className="flex flex-col h-full overflow-auto p-4 gap-4">
      <h4 className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">Settings</h4>

      <div>
        <label className="text-xs text-[var(--color-text-muted)]">Name</label>
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={80}
          className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
        />
      </div>

      <div>
        <label className="text-xs text-[var(--color-text-muted)]">Description</label>
        <textarea
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          rows={2}
          maxLength={500}
          className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded resize-none"
        />
      </div>

      <div>
        <label className="text-xs text-[var(--color-text-muted)]">Theme colour</label>
        <div className="flex flex-wrap gap-2 mt-1">
          {PALETTE.map((c) => (
            <button
              key={c}
              type="button"
              onClick={() => setColor(c)}
              className={`w-7 h-7 rounded-full border-2 transition-transform ${
                color === c ? "border-[var(--color-text)] scale-110" : "border-transparent"
              }`}
              style={{ backgroundColor: c }}
              aria-label={`Colour ${c}`}
            />
          ))}
        </div>
      </div>

      <div>
        <label className="text-xs text-[var(--color-text-muted)]">Primary action</label>
        <select
          value={primaryActionComponentId ?? ""}
          onChange={(e) => setPrimaryActionComponentId(e.target.value || null)}
          className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
        >
          <option value="">None</option>
          {components.map((c) => (
            <option key={c.id} value={c.id} disabled={c.closed}>{componentText(c)}</option>
          ))}
        </select>
        <div className="text-[11px] text-[var(--color-text-muted)] mt-1">
          The CTA on this app&apos;s home dashboard. Pair with a primary-action wire so submitting it creates an app instance.
        </div>
      </div>

      <div>
        <label className="text-xs text-[var(--color-text-muted)]">Edit permission</label>
        <select
          value={editScope}
          onChange={(e) => setEditScope(e.target.value as AppEditScope)}
          className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
        >
          <option value="CREATOR_ONLY">Only the creator</option>
          <option value="CREATOR_AND_ADMINS">Creator + workspace admins</option>
          <option value="ANYONE">Anyone in the workspace</option>
        </select>
      </div>

      <div>
        <label className="text-xs text-[var(--color-text-muted)]">Use permission</label>
        <select
          value={useScope}
          onChange={(e) => setUseScope(e.target.value as AppUseScope)}
          className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
        >
          <option value="MEMBERS">Workspace members only</option>
          <option value="MEMBERS_AND_GUESTS">Members + GUESTs</option>
        </select>
      </div>

      {error && <div className="text-sm text-[var(--color-danger)]">{error}</div>}

      <button
        type="button"
        onClick={save}
        disabled={!dirty || updateApp.isPending}
        className="px-4 py-2 text-sm bg-[var(--color-accent)] text-white rounded hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
      >
        {updateApp.isPending ? "Saving…" : dirty ? "Save changes" : "No changes"}
      </button>

      <div className="border-t border-[var(--color-border)] pt-4 mt-2">
        <h4 className="text-xs uppercase tracking-wide text-[var(--color-danger)] mb-2">Danger zone</h4>
        {!confirmDelete ? (
          <button
            type="button"
            onClick={() => setConfirmDelete(true)}
            className="text-sm text-[var(--color-danger)] hover:underline"
          >
            Delete this app
          </button>
        ) : (
          <div className="p-3 rounded border border-[var(--color-danger)] bg-[var(--color-danger)]/10">
            <div className="text-sm font-medium mb-2">Delete "{app.name}"?</div>
            <label className="flex items-start gap-2 cursor-pointer mb-1">
              <input type="radio" checked={deleteCascade === "none"} onChange={() => setDeleteCascade("none")} className="mt-0.5" />
              <span className="text-xs">Keep all components (default — safe; the underlying forms / projects / etc. survive)</span>
            </label>
            <label className="flex items-start gap-2 cursor-pointer mb-1">
              <input type="radio" checked={deleteCascade === "created-by-app"} onChange={() => setDeleteCascade("created-by-app")} className="mt-0.5" />
              <span className="text-xs">Delete components created from inside this app (referenced primitives stay)</span>
            </label>
            <label className="flex items-start gap-2 cursor-pointer mb-2">
              <input type="radio" checked={deleteCascade === "all"} onChange={() => setDeleteCascade("all")} className="mt-0.5" />
              <span className="text-xs"><strong>Delete every primitive</strong> this app references — destructive (admin override)</span>
            </label>
            {deleteCascade !== "none" && closedCount > 0 && (
              <p className="mb-2 text-xs">
                {closedCount === 1 ? "1 project or page is" : `${closedCount} projects or pages are`} closed to you and will stay.
              </p>
            )}
            <div className="flex gap-2">
              <button
                type="button"
                onClick={doDelete}
                disabled={deleteApp.isPending}
                className="px-3 py-1 text-sm bg-[var(--color-danger)] text-white rounded hover:opacity-90 disabled:opacity-50"
              >
                {deleteApp.isPending ? "Deleting…" : "Delete app"}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="px-3 py-1 text-sm rounded border border-[var(--color-border)]"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

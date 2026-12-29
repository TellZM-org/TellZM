"use client";

import { useEffect, useState } from "react";
import type { App, AppComponent, AppEditScope, AppUseScope } from "@axon/shared-types";
import { useAppDeletionPreview, useDeleteApp, useUpdateApp, type DeleteCascade } from "../../../hooks/useApps";
import { useRouter } from "next/navigation";
import { useCompanySlug } from "../../../hooks/useCompanySlug";
import { useMe } from "../../../hooks/useWorkspace";
import { errorText } from "../../../lib/api-client";
import { componentText, keptText, namesOfComponents } from "../../../lib/closed-app-parts";
import { DeletionPreview } from "../DeletionPreview";
import { useToast } from "../../ui/Toast";

const CREATOR_DECIDES = "Only the person who made this app can change who may edit and use it.";
const CASCADES: { value: DeleteCascade; label: string }[] = [
  { value: "none", label: "Delete only the app. Its forms, projects and other parts stay." },
  { value: "created-by-app", label: "Also delete the parts that were made inside this app." },
  { value: "all", label: "Also delete every part of this app, as far as you may delete it." },
];

const PALETTE = [
  "#7C6FF7", "#FBBF24", "#34D399", "#FB923C", "#60A5FA",
  "#F87171", "#A78BFA", "#F472B6", "#10B981", "#EAB308",
];

export function AppSettingsPanel({
  app,
  components,
  workspaceSlug,
  canEdit,
}: {
  app: App;
  components: AppComponent[];
  workspaceSlug: string;
  canEdit: boolean;
}) {
  const companySlug = useCompanySlug();
  const [name, setName] = useState(app.name);
  const [description, setDescription] = useState(app.description ?? "");
  const [color, setColor] = useState(app.color);
  const [editScope, setEditScope] = useState<AppEditScope>(app.editScope);
  const [useScope, setUseScope] = useState<AppUseScope>(app.useScope);
  const [primaryActionComponentId, setPrimaryActionComponentId] = useState<string | null>(app.primaryActionComponentId);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleteCascade, setDeleteCascade] = useState<DeleteCascade>("none");
  const [error, setError] = useState<string | null>(null);

  const router = useRouter();
  const updateApp = useUpdateApp(app.workspaceId);
  const deleteApp = useDeleteApp(app.workspaceId);
  const { toast } = useToast();
  const { data: me } = useMe();
  const scopeReason = canEdit && me !== undefined && me.id !== app.createdById ? CREATOR_DECIDES : undefined;
  const preview = useAppDeletionPreview(app.id, deleteCascade, canEdit && confirmDelete);
  const nameOf = namesOfComponents(components);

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
      setError(errorText(e, "Save failed"));
    }
  };

  const doDelete = async () => {
    try {
      const deleted = await deleteApp.mutateAsync({ id: app.id, cascadePrimitives: deleteCascade });
      const kept = keptText(deleted.keptPrimitives, nameOf);
      if (kept !== null) toast("info", `The app was deleted. ${kept}`);
      router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/apps`);
    } catch (e) {
      setError(errorText(e, "Delete failed"));
    }
  };

  return (
    <fieldset disabled={!canEdit} className="flex flex-col h-full min-w-0 overflow-auto p-4 gap-4">
      <h4 className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">Settings</h4>
      {!canEdit && <p className="text-xs text-text-muted">You may not edit this app, so you can only read its settings.</p>}

      <div>
        <label htmlFor="app-name" className="text-xs text-[var(--color-text-muted)]">Name</label>
        <input
          id="app-name"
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
        <label htmlFor="app-edit-scope" className="text-xs text-[var(--color-text-muted)]">Edit permission</label>
        <select
          id="app-edit-scope"
          disabled={scopeReason !== undefined}
          aria-describedby={scopeReason && "app-scope-reason"}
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
        <label htmlFor="app-use-scope" className="text-xs text-[var(--color-text-muted)]">Use permission</label>
        <select
          id="app-use-scope"
          disabled={scopeReason !== undefined}
          aria-describedby={scopeReason && "app-scope-reason"}
          value={useScope}
          onChange={(e) => setUseScope(e.target.value as AppUseScope)}
          className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
        >
          <option value="MEMBERS">Workspace members only</option>
          <option value="MEMBERS_AND_GUESTS">Members + GUESTs</option>
        </select>
        {scopeReason && <p id="app-scope-reason" className="mt-1 text-[11px] text-text-muted">{scopeReason}</p>}
      </div>

      {error && <div role="alert" className="text-sm text-[var(--color-danger)]">{error}</div>}

      {canEdit && <button
        type="button"
        onClick={save}
        disabled={!dirty || updateApp.isPending}
        className="px-4 py-2 text-sm bg-[var(--color-accent)] text-white rounded hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
      >
        {updateApp.isPending ? "Saving…" : dirty ? "Save changes" : "No changes"}
      </button>}

      {canEdit && <div className="border-t border-[var(--color-border)] pt-4 mt-2">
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
            {CASCADES.map(({ value, label }) => (
              <label key={value} className="flex items-start gap-2 cursor-pointer mb-1">
                <input type="radio" name="delete-app" checked={deleteCascade === value} onChange={() => setDeleteCascade(value)} className="mt-0.5" />
                <span className="text-xs">{label}</span>
              </label>
            ))}
            <div className="mt-3">
              <DeletionPreview preview={preview} nameOf={nameOf} />
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={doDelete}
                disabled={deleteApp.isPending || !preview.isSuccess}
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
      </div>}
    </fieldset>
  );
}

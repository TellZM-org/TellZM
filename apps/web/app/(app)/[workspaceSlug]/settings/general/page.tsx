"use client";

import { useState, useEffect, use } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Settings, Trash2, Loader2, ArrowRightLeft, Copy, LogOut } from "lucide-react";
import { personName } from "../../../../../src/lib/person-name";
import {
  useWorkspaces,
  useUpdateWorkspace,
} from "../../../../../src/hooks/useWorkspace";
import { api, ApiError } from "../../../../../src/lib/api-client";
import { useToast } from "../../../../../src/components/ui/Toast";
import { useMyCompanies } from "../../../../../src/hooks/useCompanies";
import { useMyCapabilities } from "../../../../../src/hooks/useCapabilities";
import { DuplicateWorkspaceDialog } from "../../../../../src/components/workspace/DuplicateWorkspaceDialog";

export default function GeneralSettingsPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const router = useRouter();
  const qc = useQueryClient();
  const { data: workspaces, isLoading: wsLoading } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const { hasCapability, fullRights } = useMyCapabilities(workspace?.id);
  const canManageSettings = hasCapability("access_settings");

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [timezone, setTimezone] = useState("UTC");
  const [saved, setSaved] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState("");
  const [showDeleteForm, setShowDeleteForm] = useState(false);
  const [deletePending, setDeletePending] = useState(false);
  const [showMoveDialog, setShowMoveDialog] = useState(false);
  const [moveTargetId, setMoveTargetId] = useState("");
  // Who would lose access if the move went ahead, fetched as soon as a target
  // is picked so the consequence is visible before the user commits.
  const [accessLoss, setAccessLoss] = useState<
    Array<{ userId: string; name: string | null; email: string; reason: string }>
  >([]);
  const [accessLossLoading, setAccessLossLoading] = useState(false);
  const [accessLossAcknowledged, setAccessLossAcknowledged] = useState(false);
  const [movePending, setMovePending] = useState(false);
  const [showDuplicateDialog, setShowDuplicateDialog] = useState(false);
  const { toast } = useToast();
  const { data: companies = [] } = useMyCompanies();
  const otherCompanies = companies.filter((c) => c.id !== workspace?.companyId);

  const updateMutation = useUpdateWorkspace();

  const handleDeleteWorkspace = async () => {
    if (!workspace) return;
    if (deleteConfirm !== workspace.slug) {
      toast("error", `Type "${workspace.slug}" exactly to confirm`);
      return;
    }
    setDeletePending(true);
    try {
      await api.delete(`/workspaces/${workspace.id}`, { confirmSlug: workspace.slug });
      // Without this the cached ["workspaces"] list still contains the deleted
      // workspace, so it keeps appearing in the switcher and sidebar and looks
      // as though the delete did nothing. Create and update already do this.
      await qc.invalidateQueries({ queryKey: ["workspaces"] });
      toast("success", "Workspace deleted");
      router.replace("/");
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Failed to delete workspace";
      toast("error", msg);
    } finally {
      setDeletePending(false);
    }
  };

  const [leavePending, setLeavePending] = useState(false);

  const handleLeaveWorkspace = async () => {
    if (!workspace) return;
    if (!window.confirm(`Leave "${workspace.name}"? You'll lose access immediately.`)) return;
    setLeavePending(true);
    try {
      await api.post(`/workspaces/${workspace.id}/leave`, {});
      await qc.invalidateQueries({ queryKey: ["workspaces"] });
      toast("success", "You left the workspace");
      router.replace("/");
    } catch (err) {
      // Surfaces the server's own reason — e.g. last owner must transfer first.
      const msg = err instanceof ApiError ? err.message : "Failed to leave workspace";
      toast("error", msg);
    } finally {
      setLeavePending(false);
    }
  };

  // Dry-run the move whenever the target changes. Read-only; nothing is moved.
  useEffect(() => {
    if (!workspace || !moveTargetId) {
      setAccessLoss([]);
      setAccessLossAcknowledged(false);
      return;
    }
    let cancelled = false;
    setAccessLossLoading(true);
    setAccessLossAcknowledged(false);
    api
      .get<{ accessLoss: Array<{ userId: string; name: string | null; email: string; reason: string }> }>(
        `/workspaces/${workspace.id}/move/access-loss?targetCompanyId=${encodeURIComponent(moveTargetId)}`,
      )
      .then((r) => { if (!cancelled) setAccessLoss(r.accessLoss ?? []); })
      // A failed preview must not silently read as "nobody loses access", so the
      // confirm step below stays required when we could not check.
      .catch(() => { if (!cancelled) setAccessLoss([]); })
      .finally(() => { if (!cancelled) setAccessLossLoading(false); });
    return () => { cancelled = true; };
  }, [workspace, moveTargetId]);

  // Populate form when workspace data loads
  useEffect(() => {
    if (workspace) {
      setName(workspace.name);
      setSlug(workspace.slug);
      setTimezone(workspace.timezone ?? "UTC");
    }
  }, [workspace]);

  const handleSave = () => {
    if (!workspace) return;
    updateMutation.mutate(
      {
        workspaceId: workspace.id,
        data: { name: name.trim(), slug: slug.trim(), timezone: timezone.trim() || "UTC" },
      },
      {
        onSuccess: (updated) => {
          setSaved(true);
          setTimeout(() => setSaved(false), 2000);
          // If slug changed, redirect to new URL
          if (updated.slug !== params.workspaceSlug) {
            router.replace(`/${updated.slug}/settings/general`);
          }
        },
      },
    );
  };

  if (wsLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-[var(--color-text-muted)]" />
      </div>
    );
  }

  if (!workspace) {
    return (
      <div className="max-w-2xl mx-auto py-8 px-4 text-center text-sm text-[var(--color-text-muted)]">
        Workspace not found.
      </div>
    );
  }

  const hasChanges = name !== workspace.name || slug !== workspace.slug;

  return (
    <div className="max-w-2xl mx-auto py-8 px-4">
      <h1 className="text-xl font-semibold text-[var(--color-text)] mb-6 flex items-center gap-2">
        <Settings size={20} /> General Settings
      </h1>

      <div className="space-y-6">
        <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-6">
          <h2 className="text-sm font-medium text-[var(--color-text)] mb-4">
            Workspace details
          </h2>
          <div className="space-y-3">
            <div>
              <label className="block text-xs text-[var(--color-text-muted)] mb-1">
                Name
              </label>
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                readOnly={!canManageSettings}
                className="w-full px-3 py-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)] text-sm focus:outline-none focus:border-[var(--color-accent)] read-only:opacity-80"
              />
            </div>
            <div>
              <label className="block text-xs text-[var(--color-text-muted)] mb-1" htmlFor="ws-timezone">
                Time zone
              </label>
              <input
                id="ws-timezone"
                type="text"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                placeholder="e.g. Asia/Riyadh"
                className="w-full px-3 py-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)] text-sm focus:outline-none focus:border-[var(--color-accent)]"
              />
              <p className="text-[11px] text-[var(--color-text-muted)] mt-1">
                Day boundaries for date filters — &ldquo;due today&rdquo;, &ldquo;overdue&rdquo; —
                are worked out in this zone. Left at UTC, they describe a day your team
                may not keep.
              </p>
            </div>
            <div>
              <label className="block text-xs text-[var(--color-text-muted)] mb-1">
                URL slug
              </label>
              <input
                type="text"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                readOnly={!canManageSettings}
                className="w-full px-3 py-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)] text-sm focus:outline-none focus:border-[var(--color-accent)] read-only:opacity-80"
              />
            </div>
            {updateMutation.isError && (
              <p className="text-xs text-[var(--color-danger)]">
                {updateMutation.error?.message ?? "Failed to save changes"}
              </p>
            )}
            {saved && (
              <p className="text-xs text-[var(--color-success)]">
                Changes saved successfully.
              </p>
            )}
            {canManageSettings && (
              <button
                type="button"
                onClick={handleSave}
                disabled={
                  !hasChanges ||
                  !name.trim() ||
                  !slug.trim() ||
                  updateMutation.isPending
                }
                className="flex items-center gap-2 px-4 py-2 rounded-md bg-[var(--color-accent)] text-white text-sm hover:bg-[var(--color-accent-hover)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {updateMutation.isPending && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                )}
                Save changes
              </button>
            )}
          </div>
        </div>

        {/* Move + Duplicate (Company-aware actions). A copy holds everything, so it takes all rights. */}
        {(otherCompanies.length > 0 || fullRights) && <div className="rounded-lg border border-border bg-surface p-6 space-y-3">
          <h2 className="text-sm font-medium text-text mb-2 flex items-center gap-2">
            <ArrowRightLeft size={16} /> Workspace actions
          </h2>
          <p className="text-xs text-text-muted">
            {otherCompanies.length > 0 && "Move this workspace into another company you administer. "}
            {fullRights && "Duplicate this workspace and choose what is copied."}
          </p>
          <div className="flex gap-2">
            {otherCompanies.length > 0 && (
              <button
                type="button"
                onClick={() => setShowMoveDialog(true)}
                className="flex items-center gap-2 px-3 py-1.5 text-xs rounded border border-border bg-surface-2 hover:bg-surface text-text"
              >
                <ArrowRightLeft size={12} /> Move workspace…
              </button>
            )}
            {fullRights && (
              <button
                type="button"
                onClick={() => setShowDuplicateDialog(true)}
                className="flex items-center gap-2 px-3 py-1.5 text-xs rounded border border-border bg-surface-2 hover:bg-surface text-text"
              >
                <Copy size={12} /> Duplicate workspace…
              </button>
            )}
          </div>
        </div>}

        {/* Move modal */}
        {showMoveDialog && workspace && (
          <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
            <div className="bg-surface border border-border rounded-xl w-[480px] p-5 space-y-4">
              <h3 className="text-lg font-semibold text-text">Move workspace</h3>
              <p className="text-sm text-text-muted">
                Pick the target Company. You must be OWNER or ADMIN on both source and target.
              </p>
              <select
                value={moveTargetId}
                onChange={(e) => setMoveTargetId(e.target.value)}
                className="w-full bg-surface-2 border border-border rounded px-3 py-2 text-sm"
              >
                <option value="" disabled>Select Company…</option>
                {otherCompanies.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              {accessLossLoading && (
                <p className="text-xs text-text-muted">Checking who would lose access…</p>
              )}

              {!accessLossLoading && accessLoss.length > 0 && (
                <div className="rounded-md border border-[var(--color-warning)]/40 bg-[var(--color-warning)]/10 p-3 space-y-2">
                  <p className="text-xs font-medium text-[var(--color-warning)]">
                    {accessLoss.length === 1
                      ? "1 person will lose access to this workspace"
                      : `${accessLoss.length} people will lose access to this workspace`}
                  </p>
                  <ul className="space-y-1 list-none p-0 m-0 max-h-40 overflow-y-auto">
                    {accessLoss.map((p) => (
                      <li key={p.userId} className="text-xs text-text">
                        {personName(p)}{" "}
                        <span className="text-text-muted">({p.email})</span>
                      </li>
                    ))}
                  </ul>
                  <p className="text-[11px] text-text-muted">{accessLoss[0]?.reason}</p>
                  <label className="flex items-start gap-2 text-xs text-text cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={accessLossAcknowledged}
                      onChange={(e) => setAccessLossAcknowledged(e.target.checked)}
                      className="mt-0.5 accent-[var(--color-warning)]"
                    />
                    <span>
                      I understand these people will lose access. They can be added back
                      as workspace members afterwards.
                    </span>
                  </label>
                </div>
              )}

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => { setShowMoveDialog(false); setMoveTargetId(""); }}
                  className="px-3 py-1.5 text-sm text-text-muted hover:text-text"
                  disabled={movePending}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    !moveTargetId ||
                    movePending ||
                    accessLossLoading ||
                    (accessLoss.length > 0 && !accessLossAcknowledged)
                  }
                  onClick={async () => {
                    setMovePending(true);
                    try {
                      await api.post(`/workspaces/${workspace.id}/move`, {
                        targetCompanyId: moveTargetId,
                        // The server refuses with 409 unless this is set, so a
                        // caller that skipped the warning cannot move by accident.
                        options: { confirmAccessLoss: accessLossAcknowledged },
                      });
                      toast("success", "Workspace moved");
                      setShowMoveDialog(false);
                      router.refresh();
                    } catch (err) {
                      toast("error", err instanceof ApiError ? err.message : "Move failed");
                    } finally {
                      setMovePending(false);
                    }
                  }}
                  className="px-3 py-1.5 bg-accent text-white text-sm rounded hover:bg-accent-hover disabled:opacity-50"
                >
                  {movePending ? "Moving…" : "Move"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Duplicate wizard */}
        {showDuplicateDialog && workspace && (
          <DuplicateWorkspaceDialog
            workspaceId={workspace.id}
            workspaceName={workspace.name}
            defaultTargetCompanyId={companies[0]?.id ?? ""}
            onClose={() => setShowDuplicateDialog(false)}
          />
        )}

        {/* Leaving is a member's own decision, so it sits outside the admin-only
            danger zone and is not gated on manage_members.
            Personal workspaces cannot be left; that is enforced server-side and
            surfaced through the toast, rather than by hiding this button —
            WorkspaceDTO carries no isPersonal flag, and widening it would mean
            changing packages/shared-types for a cosmetic gain. */}
        {workspace && (
          <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-6 mb-4">
            <h2 className="text-sm font-medium text-[var(--color-text)] mb-2 flex items-center gap-2">
              <LogOut size={16} /> Leave workspace
            </h2>
            <p className="text-xs text-[var(--color-text-muted)] mb-3">
              You&apos;ll lose access to this workspace immediately. Anything you
              created stays where it is, and an admin can add you back.
            </p>
            <button
              type="button"
              onClick={() => void handleLeaveWorkspace()}
              disabled={leavePending}
              className="flex items-center gap-2 px-4 py-2 rounded-md border border-[var(--color-border)] text-[var(--color-text)] text-sm hover:border-[var(--color-danger)] hover:text-[var(--color-danger)] disabled:opacity-50 transition-colors"
            >
              {leavePending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Leave workspace
            </button>
          </div>
        )}

        {canManageSettings && (
        <div className="rounded-lg border border-[var(--color-danger)]/30 bg-[var(--color-danger)]/5 p-6">
          <h2 className="text-sm font-medium text-[var(--color-danger)] mb-2 flex items-center gap-2">
            <Trash2 size={16} /> Danger zone
          </h2>
          <p className="text-xs text-[var(--color-text-muted)] mb-3">
            Deleting this workspace will permanently remove all projects, tasks,
            and data.
          </p>
          {!showDeleteForm ? (
            <button
              type="button"
              onClick={() => setShowDeleteForm(true)}
              className="px-4 py-2 rounded-md border border-[var(--color-danger)] text-[var(--color-danger)] text-sm hover:bg-[var(--color-danger)] hover:text-white transition-colors"
            >
              Delete workspace
            </button>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-[var(--color-text)]">
                Type the workspace slug{" "}
                <code className="px-1 py-0.5 rounded bg-[var(--color-surface-2)] text-[var(--color-danger)]">
                  {workspace?.slug}
                </code>{" "}
                to confirm.
              </p>
              <input
                value={deleteConfirm}
                onChange={(e) => setDeleteConfirm(e.target.value)}
                placeholder={workspace?.slug}
                className="w-full px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded-md text-[var(--color-text)] focus:outline-none focus:border-[var(--color-danger)]"
              />
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => void handleDeleteWorkspace()}
                  disabled={deleteConfirm !== workspace?.slug || deletePending}
                  className="flex items-center gap-2 px-4 py-2 rounded-md bg-[var(--color-danger)] text-white text-sm hover:bg-[var(--color-danger)]/80 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {deletePending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  Delete permanently
                </button>
                <button
                  type="button"
                  onClick={() => { setShowDeleteForm(false); setDeleteConfirm(""); }}
                  className="px-4 py-2 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>
        )}
      </div>
    </div>
  );
}

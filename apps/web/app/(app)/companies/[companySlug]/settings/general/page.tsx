"use client";

import { useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { Loader2, Save, Lock, LogOut, Trash2 } from "lucide-react";
import { product } from "@edition/product";
import { useCompanyBySlug } from "../../../../../../src/hooks/useCompanyBySlug";
import { useUpdateCompany } from "../../../../../../src/hooks/useCompanies";
import { useDeleteCompany, exportErrorMessage } from "../../../../../../src/hooks/useAccount";
import { api, ApiError } from "../../../../../../src/lib/api-client";
import { useToast } from "../../../../../../src/components/ui/Toast";
import { useLeavingCompany } from "../../../../../../src/components/access/useLeavingCompany";
import { changeErrorText } from "../../../../../../src/lib/access-loss";
import { DeleteCompanyDialog } from "../../../../../../src/components/account/DeleteCompanyDialog";
import { useQueryClient } from "@tanstack/react-query";

const SLUG_RE = /^[a-z0-9-]+$/;

export default function CompanyGeneralPage() {
  const params = useParams<{ companySlug: string }>();
  const router = useRouter();
  const { data: company, isLoading } = useCompanyBySlug(params?.companySlug);
  const update = useUpdateCompany(company?.id ?? "");
  const { toast } = useToast();
  const qc = useQueryClient();
  const [leavePending, setLeavePending] = useState(false);
  const { leave, dialog: leavingDialog } = useLeavingCompany({
    title: "You lose these workspaces too",
    note: "If you come back to the company, an administrator of each workspace has to let you in again.",
    confirm: "Leave company",
  });

  const onLeave = async () => {
    if (!company) return;
    if (!window.confirm(`Leave "${company.name}"?`)) return;
    setLeavePending(true);
    try {
      await leave((confirmation) => api.post(`/companies/${company.id}/leave`, confirmation));
      await qc.invalidateQueries({ queryKey: ["companies"] });
      // Workspace visibility follows company membership, so that list is stale too.
      await qc.invalidateQueries({ queryKey: ["workspaces"] });
      toast("success", "You left the company");
      router.replace("/");
    } catch (err) {
      // Surfaces the server's reason — e.g. last owner must transfer first.
      const text = changeErrorText(err, "Failed to leave company");
      if (text !== null) toast("error", text);
    } finally {
      setLeavePending(false);
    }
  };
  const [name, setName] = useState<string | null>(null);
  const [slug, setSlug] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const deleteCompany = useDeleteCompany();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [subscriptionActive, setSubscriptionActive] = useState(false);
  const isOwner = company?.callerRole === "OWNER";

  if (isLoading) {
    return (
      <div className="flex items-center justify-center p-12">
        <Loader2 size={20} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (!company) {
    return (
      <div className="max-w-2xl mx-auto p-6">
        <div className="border border-danger/40 bg-danger/10 rounded-xl p-4 text-sm text-danger flex items-start gap-3">
          <Lock size={16} className="mt-0.5 shrink-0" />
          <div>
            <div className="font-medium">Company not found</div>
            <div className="text-text-muted text-xs mt-1">
              You may not be a member of this Company.
            </div>
          </div>
        </div>
      </div>
    );
  }

  const currentName = name ?? company.name;
  const currentSlug = slug ?? company.slug;
  const canEdit = company.callerRole === "OWNER" || company.callerRole === "ADMIN";

  const nameChanged = currentName.trim() !== company.name && currentName.trim().length > 0;
  const slugChanged = currentSlug.trim() !== company.slug;
  const slugValid =
    currentSlug.trim().length >= 2 &&
    currentSlug.trim().length <= 80 &&
    SLUG_RE.test(currentSlug.trim());
  const dirty = nameChanged || slugChanged;
  const canSave = dirty && (!slugChanged || slugValid) && canEdit && !update.isPending;

  async function onSave() {
    if (!canSave || !company) return;
    setError(null);
    const patch: { name?: string; slug?: string } = {};
    if (nameChanged) patch.name = currentName.trim();
    if (slugChanged) patch.slug = currentSlug.trim();
    try {
      const updated = await update.mutateAsync(patch);
      if (slugChanged) {
        router.replace(`/companies/${updated.slug}/settings/general`);
      } else {
        setName(null);
        setSlug(null);
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Failed to save";
      setError(/conflict|already/i.test(msg) ? "Slug is already taken." : msg);
    }
  }

  return (
    <div className="max-w-2xl mx-auto p-6 space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-text">General</h1>
        <p className="mt-1 text-sm text-text-muted">
          Top-level settings for the <strong className="text-text">{company.name}</strong> company.
        </p>
      </header>

      <div className="space-y-2">
        <label className="text-sm text-text-muted">Name</label>
        <input
          type="text"
          value={currentName}
          disabled={!canEdit}
          onChange={(e) => setName(e.target.value)}
          className="w-full bg-surface border border-border rounded px-3 py-2 text-sm text-text disabled:opacity-50"
        />
      </div>

      <div className="space-y-2">
        <label className="text-sm text-text-muted">Slug (URL)</label>
        <input
          type="text"
          value={currentSlug}
          disabled={!canEdit}
          onChange={(e) => setSlug(e.target.value.toLowerCase())}
          minLength={2}
          maxLength={80}
          pattern="[a-z0-9\-]+"
          className="w-full bg-surface border border-border rounded px-3 py-2 text-sm text-text font-mono disabled:opacity-50"
        />
        <div className="text-[11px] text-text-muted">
          Lowercase letters, digits, and hyphens. 2–80 characters.
          {slugChanged && !slugValid && (
            <span className="text-danger ml-1">Invalid format.</span>
          )}
          {slugChanged && slugValid && (
            <span className="ml-1">
              Changing the slug will redirect you to <code className="text-text">/companies/{currentSlug.trim()}/settings/general</code> after save.
            </span>
          )}
        </div>
      </div>

      {product.plans && (
        <div className="space-y-2">
          <label className="text-sm text-text-muted">Plan</label>
          <code className="block text-sm font-mono text-text-muted">{company.plan}</code>
        </div>
      )}

      <div className="grid grid-cols-2 gap-4">
        <Stat label="Workspaces" value={company.workspaceCount} />
        <Stat label="Members" value={company.memberCount} />
      </div>

      {error && (
        <div className="text-xs text-danger border border-danger/40 bg-danger/10 rounded px-2 py-1.5">
          {error}
        </div>
      )}

      <button
        type="button"
        disabled={!canSave}
        onClick={onSave}
        className="inline-flex items-center gap-2 px-3 py-1.5 bg-accent text-white rounded text-sm hover:bg-accent-hover disabled:opacity-50"
      >
        {update.isPending ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
        {update.isPending ? "Saving…" : "Save"}
      </button>
      {!canEdit && (
        <p className="text-xs text-text-muted">Only Company OWNER or ADMIN can edit these fields.</p>
      )}

      {/* Leaving is the member's own decision, so this is not gated on
          canEdit — removeMember requires ADMIN/OWNER, which is exactly why an
          ordinary member previously had no way out. */}
      <div className="border border-border rounded-xl bg-surface p-4 mt-6 space-y-2">
        <h2 className="text-sm font-medium text-text flex items-center gap-2">
          <LogOut size={16} /> Leave company
        </h2>
        <p className="text-xs text-text-muted">
          You&apos;ll lose access to this company&apos;s workspaces immediately. Anything you
          created stays where it is. If you come back later, each workspace has to let you in again.
        </p>
        {leavingDialog}
        <button
          type="button"
          onClick={() => void onLeave()}
          disabled={leavePending}
          className="inline-flex items-center gap-2 px-3 py-1.5 rounded border border-border text-text text-sm hover:border-danger hover:text-danger disabled:opacity-50 transition-colors"
        >
          {leavePending && <Loader2 size={14} className="animate-spin" />}
          Leave company
        </button>
      </div>

      {/* Deleting is the owner's action (the API refuses anyone else with
          403), confirmed by typing the slug — feature 078 T131. */}
      {isOwner && product.severalCompanies && (
        <div className="border border-danger/40 rounded-xl bg-surface p-4 mt-2 space-y-2">
          <h2 className="text-sm font-medium text-text flex items-center gap-2">
            <Trash2 size={16} className="text-danger" /> Delete company
          </h2>
          <p className="text-xs text-text-muted">
            Deletes <strong className="text-text">{company.name}</strong> and all of its
            workspaces. Members lose access immediately; the data is kept for 30 days, then
            removed for good. This cannot be undone.
          </p>
          <button
            type="button"
            onClick={() => {
              setDeleteError(null);
              setSubscriptionActive(false);
              setDeleteOpen(true);
            }}
            disabled={deleteCompany.isPending}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded border border-danger/40 text-danger text-sm hover:bg-danger/10 disabled:opacity-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
          >
            {deleteCompany.isPending && <Loader2 size={14} className="animate-spin" />}
            Delete company…
          </button>
        </div>
      )}

      <DeleteCompanyDialog
        open={deleteOpen}
        companySlug={company.slug}
        companyName={company.name}
        pending={deleteCompany.isPending}
        error={deleteError}
        subscriptionActive={subscriptionActive}
        billingSettingsHref={`/companies/${company.slug}/settings/billing`}
        onConfirm={(confirmSlug) => {
          deleteCompany.mutate(
            { companyId: company.id, confirmSlug },
            {
              onSuccess: () => {
                setDeleteOpen(false);
                void qc.invalidateQueries({ queryKey: ["companies"] });
                void qc.invalidateQueries({ queryKey: ["workspaces"] });
                toast("success", "Company deleted");
                router.replace("/");
              },
              onError: (e) => {
                if (e instanceof ApiError && e.code === "SUBSCRIPTION_ACTIVE") {
                  setSubscriptionActive(true);
                }
                setDeleteError(exportErrorMessage(e));
              },
            },
          );
        }}
        onCancel={() => {
          setDeleteOpen(false);
          setDeleteError(null);
          setSubscriptionActive(false);
        }}
      />
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number }) {
  return (
    <div className="border border-border rounded-xl bg-surface p-4">
      <div className="text-2xl font-semibold text-text">{value}</div>
      <div className="text-xs text-text-muted">{label}</div>
    </div>
  );
}

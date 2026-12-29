"use client";

// 062 FR-012 / SC-007 — every live public form in one place, with an off switch.
import { useParams } from "next/navigation";
import { useState } from "react";
import { Loader2, Globe, Copy, Check } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { useMyCapabilities } from "../../../../../src/hooks/useCapabilities";
import { errorText } from "../../../../../src/lib/api-client";
import { useIsGuest, useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { usePublishedForms, usePublishForm, useUnpublishForm } from "../../../../../src/hooks/usePublishedForms";

export default function PublicFormsSettingsPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const workspaceSlug = params?.workspaceSlug ?? "";
  const { data: workspace } = useWorkspaceBySlug(workspaceSlug);
  const workspaceId = workspace?.id;
  const forms = usePublishedForms(workspaceId);
  const unpublish = useUnpublishForm(workspaceId);
  const takeOver = usePublishForm(workspaceId);
  const { administrator } = useMyCapabilities(workspaceId);
  const isGuest = useIsGuest(workspaceId);
  const failure = takeOver.error ?? unpublish.error;
  const [copied, setCopied] = useState<string | null>(null);

  if (forms.isLoading) {
    return (
      <div className="flex items-center justify-center p-12">
        <Loader2 size={20} className="animate-spin text-text-muted" />
      </div>
    );
  }

  const rows = forms.data ?? [];

  return (
    <div className="max-w-3xl mx-auto p-6 space-y-4">
      <div>
        <h1 className="text-lg font-semibold text-text flex items-center gap-2">
          <Globe size={18} className="text-info" />
          Public forms
        </h1>
        <p className="text-xs text-text-muted mt-1">
          Anyone holding one of these links can submit entries into the space it names,
          without an account. The link is the only thing protecting the form, so a link
          that has been shared more widely than intended can only be dealt with here.
        </p>
      </div>

      {failure && (
        <p role="alert" className="text-sm text-danger">{errorText(failure, "That did not work. Try again.")}</p>
      )}

      {rows.length === 0 ? (
        <div className="border border-border rounded-lg p-8 text-center">
          <p className="text-sm text-text-muted">No public forms are live in this workspace.</p>
        </div>
      ) : (
        <ul className="space-y-2">
          {rows.map((f) => (
            <li key={f.viewId} className="border border-border rounded-lg p-3 bg-surface">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-sm text-text font-medium truncate">{f.viewName}</div>
                  <div className="text-xs text-text-muted mt-0.5">
                    files into <span className="text-text">{f.spaceName ?? "a data table"}</span>
                    {" · "}
                    {f.submissionCount} submission{f.submissionCount === 1 ? "" : "s"}
                    {f.publishedAt && (
                      <> · published {formatDistanceToNow(new Date(f.publishedAt), { addSuffix: true })}</>
                    )}
                  </div>
                  {f.stopped && <p className="text-xs text-warning mt-1">{f.stopped.message} It takes no answers.</p>}
                  <div className="flex items-center gap-2 mt-1.5">
                    <code className="text-[11px] text-text-muted break-all">{f.url}</code>
                    <button
                      type="button"
                      aria-label="Copy link"
                      onClick={() => {
                        void navigator.clipboard.writeText(f.url);
                        setCopied(f.viewId);
                        setTimeout(() => setCopied(null), 1500);
                      }}
                      className="text-text-muted hover:text-text shrink-0"
                    >
                      {copied === f.viewId ? <Check size={12} /> : <Copy size={12} />}
                    </button>
                  </div>
                </div>
                {f.stopped && administrator && (
                  <button
                    type="button"
                    disabled={takeOver.isPending}
                    onClick={() => {
                      if (confirm(`Take over "${f.viewName}"?\n\nIt takes answers again, in your name. The link stays the same.`)) takeOver.mutate(f.viewId);
                    }}
                    className="shrink-0 px-2 py-1 text-xs rounded border border-border text-text hover:bg-surface-2 disabled:opacity-50"
                  >
                    Take over
                  </button>
                )}
                {!isGuest && <button
                  type="button"
                  disabled={unpublish.isPending}
                  onClick={() => {
                    // The token rotates, so this is not a pause — say so before
                    // they do it, not after they discover the old link is dead.
                    const ok = confirm(
                      `Unpublish "${f.viewName}"?\n\nThe link stops working immediately and CANNOT be restored — publishing again produces a different link. Entries already submitted are kept.`,
                    );
                    if (ok) unpublish.mutate(f.viewId);
                  }}
                  className="shrink-0 px-2 py-1 text-xs rounded border border-danger/40 text-danger hover:bg-danger/10 disabled:opacity-50"
                >
                  Unpublish
                </button>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

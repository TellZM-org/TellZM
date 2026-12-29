"use client";

/**
 * Drafts list — workspace-wide list of in-progress process triggers.
 *
 * Shows one row per ProcessInstanceDraft. "Resume" links into the template's
 * trigger page, which auto-loads the draft.
 */

import Link from "next/link";
import { useParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, FileEdit, Loader2 } from "lucide-react";
import { api } from "../../../../../src/lib/api-client";
import { useMyCapabilities } from "../../../../../src/hooks/useCapabilities";
import { NO_DRAFTS } from "../../../../../src/lib/right-reasons";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";

type DraftListItem = {
  id: string;
  templateId: string;
  templateName: string;
  templateNameAr: string | null;
  templateStatus: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  populatedFieldCount: number;
  createdAt: string;
  createdBy: { id: string; name: string | null };
  updatedAt: string;
  lastEditedBy: { id: string; name: string | null };
};

function relTime(iso: string): string {
  const sec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.floor(sec / 3600)}h ago`;
  if (sec < 604800) return `${Math.floor(sec / 86400)}d ago`;
  return new Date(iso).toLocaleDateString();
}

export default function DraftsListPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);

  const { isSuccess, hasCapability } = useMyCapabilities(workspace?.id);
  const mayStart = hasCapability("trigger_processes");
  const { data: drafts, isLoading } = useQuery({
    queryKey: ["drafts", workspace?.id],
    queryFn: () => api.get<DraftListItem[]>(`/workspaces/${workspace!.id}/drafts`),
    enabled: !!workspace?.id && isSuccess && mayStart,
  });

  const items = drafts ?? [];

  return (
    <div className="bg-bg min-h-screen">
      <div className="max-w-5xl mx-auto px-6 py-3 border-b border-border flex items-center gap-3">
        <Link
          href={`/${params?.workspaceSlug}/processes`}
          className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text"
        >
          <ArrowLeft size={12} /> Processes
        </Link>
        <div className="h-4 w-px bg-border" />
        <h1 className="text-sm font-semibold text-text inline-flex items-center gap-2">
          <FileEdit size={14} className="text-accent" />
          Drafts
        </h1>
        <span className="text-[11px] text-text-muted">
          In-progress process triggers shared across the workspace.
        </span>
      </div>

      <div className="max-w-5xl mx-auto px-6 py-6">
        {isSuccess && !mayStart ? (
          <p role="note" className="text-sm text-text-muted">{NO_DRAFTS}</p>
        ) : isLoading ? (
          <div className="flex items-center gap-2 text-text-muted text-sm">
            <Loader2 size={14} className="animate-spin" /> Loading drafts…
          </div>
        ) : items.length === 0 ? (
          <div className="border border-border rounded-lg bg-surface p-8 text-center">
            <p className="text-sm text-text-muted">
              No drafts yet. Open any published template to start one.
            </p>
            <Link
              href={`/${params?.workspaceSlug}/processes`}
              className="inline-block mt-3 text-xs text-accent hover:underline"
            >
              Browse processes →
            </Link>
          </div>
        ) : (
          <div className="border border-border rounded-lg bg-surface overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-surface-2 text-[11px] uppercase tracking-wider text-text-muted">
                <tr>
                  <th className="px-3 py-2 text-left">Template</th>
                  <th className="px-3 py-2 text-left">Fields filled</th>
                  <th className="px-3 py-2 text-left">Last edited</th>
                  <th className="px-3 py-2 text-left">Last editor</th>
                  <th className="px-3 py-2 text-left">Started by</th>
                  <th className="px-3 py-2 text-right" />
                </tr>
              </thead>
              <tbody>
                {items.map((d) => (
                  <tr key={d.id} className="border-t border-border hover:bg-surface-2/50">
                    <td className="px-3 py-2">
                      <div className="font-medium text-text">{d.templateName}</div>
                      {d.templateNameAr && (
                        <div className="text-[11px] text-text-muted" dir="rtl" lang="ar">
                          {d.templateNameAr}
                        </div>
                      )}
                      {d.templateStatus !== "PUBLISHED" && (
                        <span className="inline-block mt-0.5 text-[10px] uppercase tracking-wider text-warning">
                          template {d.templateStatus.toLowerCase()}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-text-muted">{d.populatedFieldCount}</td>
                    <td className="px-3 py-2 text-text-muted" title={new Date(d.updatedAt).toLocaleString()}>
                      {relTime(d.updatedAt)}
                    </td>
                    <td className="px-3 py-2 text-text-muted">{d.lastEditedBy.name ?? "—"}</td>
                    <td className="px-3 py-2 text-text-muted" title={new Date(d.createdAt).toLocaleString()}>
                      {d.createdBy.name ?? "—"}
                      <div className="text-[10px] text-text-muted">{relTime(d.createdAt)}</div>
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Link
                        href={`/${params?.workspaceSlug}/processes/templates/${d.templateId}/trigger?draftId=${d.id}`}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs bg-accent text-white rounded hover:bg-accent-hover"
                      >
                        Resume
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

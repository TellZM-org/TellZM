"use client";

/**
 * FormProcessTemplate index — lists every form-process template in the workspace.
 *
 * Distinct from /processes (which lists legacy ProcessTemplates — the
 * project-process variant). Form-process templates are DAGs of forms, this is
 * the entry point for finding/opening one.
 *
 * Creation isn't in the UI yet — surfaced via MCP (`create_form_process_template_from_spec`).
 */

import Link from "next/link";
import { useParams } from "next/navigation";
import { Workflow, Clock, Hourglass, Pencil, Eye, Loader2, ArrowLeft, AlertCircle } from "lucide-react";
import { useFormProcessTemplates } from "../../../../../src/hooks/useFormProcess";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";

type FormProcessTemplate = {
  id: string;
  name: string;
  nameAr?: string | null;
  description?: string | null;
  status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  triggerFormId: string;
  triggerFormRef: string;
  slaHours: number;
  nodeCount: number;
  edgeCount: number;
  instanceCount: number;
  nameTemplate?: string | null;
  createdAt: string;
  updatedAt: string;
};

const STATUS_BADGES: Record<string, string> = {
  DRAFT: "bg-surface-2 text-text-muted border-border",
  PUBLISHED: "bg-success/10 text-success border-success/30",
  ARCHIVED: "bg-warning/10 text-warning border-warning/30",
};

export default function FormProcessTemplatesIndexPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
  const { data, isLoading } = useFormProcessTemplates(workspace?.id);
  const templates = (data ?? []) as FormProcessTemplate[];

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-5xl mx-auto p-6 space-y-5">
        <Link
          href={`/${params?.workspaceSlug}/processes`}
          className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text"
        >
          <ArrowLeft size={14} /> All processes
        </Link>

        <div className="flex items-end justify-between gap-3">
          <div>
            <h1 className="text-lg font-semibold text-text inline-flex items-center gap-2">
              <Workflow size={18} className="text-accent" /> Form-process templates
            </h1>
            <p className="text-sm text-text-muted mt-0.5">
              Multi-stage processes that drive form workflows. Open a template to review it, or edit drafts from the library page.
            </p>
          </div>
        </div>

        {isLoading && (
          <div className="text-sm text-text-muted inline-flex items-center gap-2">
            <Loader2 size={14} className="animate-spin" /> Loading templates…
          </div>
        )}

        {!isLoading && templates.length === 0 && (
          <div className="border border-border rounded-xl bg-surface p-8 text-center">
            <AlertCircle size={32} className="mx-auto text-text-muted mb-3" />
            <h2 className="text-sm font-medium text-text">No form-process templates yet</h2>
            <p className="text-xs text-text-muted mt-1.5 max-w-md mx-auto">
              Use <strong>New process</strong> on the{" "}
              <Link href={`/${params?.workspaceSlug}/processes/library`} className="text-accent hover:underline">
                Processes library
              </Link>{" "}
              to create your first template.
            </p>
          </div>
        )}

        {!isLoading && templates.length > 0 && (
          <div className="space-y-2">
            {templates.map(t => (
              <div key={t.id} className="border border-border rounded-lg bg-surface px-4 py-3 hover:border-accent/40 transition-colors">
                <div className="flex items-start justify-between gap-3 flex-wrap">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <Link
                        href={`/${params?.workspaceSlug}/processes/templates/${t.id}`}
                        className="text-sm font-medium text-text hover:text-accent"
                      >
                        {t.name}
                      </Link>
                      <span className={`text-[10px] px-1.5 py-0.5 rounded border ${STATUS_BADGES[t.status] ?? ""}`}>
                        {t.status}
                      </span>
                    </div>
                    {t.description && (
                      <p className="text-xs text-text-muted mt-1 line-clamp-2 max-w-2xl">{t.description}</p>
                    )}
                    {t.nameTemplate && (
                      <p className="text-[10px] text-text-muted mt-1 font-mono truncate">{t.nameTemplate}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-3 text-[11px] text-text-muted shrink-0">
                    <span className="inline-flex items-center gap-1" title={`${t.nodeCount} stages, ${t.edgeCount} edges`}>
                      <Workflow size={10} /> {t.nodeCount}/{t.edgeCount}
                    </span>
                    <span className="inline-flex items-center gap-1" title="Template SLA">
                      <Clock size={10} /> {t.slaHours}h
                    </span>
                    <span className="inline-flex items-center gap-1" title="Live instances">
                      <Hourglass size={10} /> {t.instanceCount}
                    </span>
                    <Link
                      href={`/${params?.workspaceSlug}/processes/templates/${t.id}`}
                      className="inline-flex items-center gap-1 text-text-muted hover:text-text px-1.5 py-1"
                    >
                      <Eye size={11} /> View
                    </Link>
                    {t.status === "DRAFT" && (
                      <Link
                        href={`/${params?.workspaceSlug}/processes/templates/${t.id}/edit`}
                        className="inline-flex items-center gap-1 text-accent hover:underline px-1.5 py-1"
                      >
                        <Pencil size={11} /> Edit
                      </Link>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

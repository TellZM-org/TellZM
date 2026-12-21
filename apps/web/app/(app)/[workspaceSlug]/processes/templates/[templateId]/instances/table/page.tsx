"use client";

/**
 * Tabular view of all instances of one form-process template (PR-O Phase C).
 *
 * Renders the cross-instance grid with frozen columns + per-stage columns +
 * CSV export. The template ID is fixed; the table component pre-loads the
 * matching template's stage schema and uses it to title the dynamic columns.
 *
 * Sibling page at /processes/instances/table (workspace-wide, all templates)
 * uses the same component without templateId.
 */

import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Loader2, Table as TableIcon } from "lucide-react";
import { useFormProcessTemplate } from "../../../../../../../../src/hooks/useFormProcess";
import { useWorkspaceBySlug } from "../../../../../../../../src/hooks/useWorkspace";
import { InstanceTable } from "../../../../../../../../src/components/form-process/InstanceTable";

export default function TemplateInstancesTablePage() {
  const params = useParams<{ workspaceSlug: string; templateId: string }>();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
  const { data: tpl, isLoading } = useFormProcessTemplate(params?.templateId);

  if (isLoading || !workspace) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={20} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (!tpl) {
    return <div className="p-6 text-sm text-danger">Template not found.</div>;
  }

  const templateName = (tpl as { name: string }).name;

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="px-4 py-3 border-b border-border bg-bg flex items-center gap-3">
        <Link
          href={`/${params?.workspaceSlug}/processes/templates/${params?.templateId}`}
          className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text"
        >
          <ArrowLeft size={12} /> Back to template
        </Link>
        <div className="h-4 w-px bg-border" />
        <h1 className="text-sm font-semibold text-text inline-flex items-center gap-2">
          <TableIcon size={14} className="text-accent" />
          Instances — {templateName}
        </h1>
      </div>
      <div className="flex-1 min-h-0">
        <InstanceTable
          workspaceSlug={params?.workspaceSlug ?? ""}
          workspaceId={workspace.id}
          templateId={params?.templateId}
        />
      </div>
    </div>
  );
}

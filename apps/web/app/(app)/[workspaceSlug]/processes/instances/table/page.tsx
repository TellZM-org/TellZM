"use client";

/**
 * Workspace-wide tabular view of all FormProcessInstances (PR-O Phase C).
 *
 * Same component as the single-template view but without templateId — the
 * grid spans every template in the workspace and includes a Template column
 * (right after Master record name) so different processes are distinguishable
 * at a glance. Stage columns are prefixed with the template name to avoid
 * collisions across templates that happen to share (stage number, field label).
 */

import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Loader2, Table as TableIcon } from "lucide-react";
import { useWorkspaceBySlug } from "../../../../../../src/hooks/useWorkspace";
import { InstanceTable } from "../../../../../../src/components/form-process/InstanceTable";

export default function WorkspaceInstancesTablePage() {
  const params = useParams<{ workspaceSlug: string }>();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);

  if (!workspace) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={20} className="animate-spin text-text-muted" />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="px-4 py-3 border-b border-border bg-bg flex items-center gap-3">
        <Link
          href={`/${params?.workspaceSlug}/processes`}
          className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text"
        >
          <ArrowLeft size={12} /> Processes
        </Link>
        <div className="h-4 w-px bg-border" />
        <h1 className="text-sm font-semibold text-text inline-flex items-center gap-2">
          <TableIcon size={14} className="text-accent" />
          All Instances
        </h1>
        <span className="text-[11px] text-text-muted">
          Cross-template grid. Use filters or template-prefixed columns to focus.
        </span>
      </div>
      <div className="flex-1 min-h-0">
        <InstanceTable
          workspaceSlug={params?.workspaceSlug ?? ""}
          workspaceId={workspace.id}
        />
      </div>
    </div>
  );
}

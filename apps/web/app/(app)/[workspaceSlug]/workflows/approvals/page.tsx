"use client";

import { use } from "react";
import Link from "next/link";
import { useWorkspaces } from "../../../../../src/hooks/useWorkspace";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";
import { ApprovalQueue } from "../../../../../src/components/workflows/approvals/ApprovalQueue";

// The admin's approval queue for the workspace's workflows (spec 080, T104).

export default function WorkflowApprovalsPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const workspaceId = workspace?.id ?? "";
  const base = `${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/workflows`;

  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center justify-between border-b border-border px-6 py-4">
        <div>
          <h1 className="text-lg font-semibold text-text">Workflow approvals</h1>
          <p className="mt-1 text-sm text-text-muted">
            Steps in these workflows act with more reach than their owner has, so an admin reviews them first.
          </p>
        </div>
        <Link href={base} className="text-sm text-accent hover:text-accent-hover">
          Back to workflows
        </Link>
      </div>
      <div className="flex-1 overflow-y-auto p-6">
        {workspaceId !== "" && (
          <ApprovalQueue workspaceId={workspaceId} workflowPath={(id) => `${base}/${id}`} />
        )}
      </div>
    </div>
  );
}

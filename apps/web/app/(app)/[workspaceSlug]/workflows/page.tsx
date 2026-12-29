"use client";

import { use } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { api } from "../../../../src/lib/api-client";
import { qk } from "../../../../src/lib/queryKeys";
import { useWorkspaces } from "../../../../src/hooks/useWorkspace";
import { useMyCapabilities } from "../../../../src/hooks/useCapabilities";
import {
  useCreateWorkflow,
  type WorkflowCreateInput,
} from "../../../../src/hooks/useWorkflowMutation";
import { WorkflowList } from "../../../../src/components/workflows/WorkflowList";
import { Loader2 } from "lucide-react";
import Link from "next/link";
import { useCompanySlug } from "../../../../src/hooks/useCompanySlug";
import { withAccess } from "../../../../src/components/access/withAccess";

type WorkflowFromAPI = {
  id: string;
  name: string;
  isActive: boolean;
  runCount: number;
  lastRunAt: string | null;
  ruleCount: number;
};

type WorkflowForList = {
  id: string;
  name: string;
  isActive: boolean;
  rulesCount: number;
  lastRunAt: string | null;
  runCount: number;
};

function WorkflowsPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const router = useRouter();
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const workspaceId = workspace?.id ?? "";
  // The list response carries no per-row permissions, so the page asks for the capability the
  // server checks (`manage_workflows`, the same test as the detail page's `permissions.canEdit`).
  const caps = useMyCapabilities(workspaceId || undefined);

  const { data: rawWorkflows, isLoading } = useQuery({
    queryKey: qk.workflows(workspaceId),
    queryFn: () => api.get<WorkflowFromAPI[]>(`/workspaces/${workspaceId}/workflows`),
    enabled: !!workspaceId,
  });

  const workflows: WorkflowForList[] = (rawWorkflows ?? []).map((wf) => ({
    id: wf.id,
    name: wf.name,
    isActive: wf.isActive,
    rulesCount: wf.ruleCount,
    lastRunAt: wf.lastRunAt,
    runCount: wf.runCount,
  }));

  const createMutation = useCreateWorkflow(workspaceId);
  const base = `${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/workflows`;

  // A new workflow is always created off; the builder opens on it so the person can check it.
  const handleCreate = (data: WorkflowCreateInput) => {
    createMutation.mutate(data, {
      onSuccess: (created) => {
        router.push(`${base}/${created.id}`);
      },
    });
  };

  const handleEdit = (id: string) => {
    router.push(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/workflows/${id}`);
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <h1 className="text-lg font-semibold text-text">Workflows</h1>
        <Link href={`${base}/approvals`} className="text-sm text-accent hover:text-accent-hover">
          Approvals
        </Link>
      </div>
      <div className="flex-1 overflow-y-auto p-6">
        <WorkflowList
          workflows={workflows}
          workspaceId={workspaceId}
          workflowPath={(id) => `${base}/${id}`}
          onEdit={handleEdit}
          onCreate={handleCreate}
          creating={createMutation.isPending}
          canEdit={caps.hasCapability("manage_workflows")}
        />
      </div>
    </div>
  );
}

export default withAccess({ notForGuests: true }, WorkflowsPage);

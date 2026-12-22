"use client";

import { use } from "react";
import { Loader2 } from "lucide-react";
import { useWorkspaces } from "../../../../src/hooks/useWorkspace";
import { WorkspaceTabBar } from "../../../../src/components/layout/WorkspaceTabBar";
import { DashboardGridView } from "../../../../src/components/dashboard/DashboardGridView";

export default function GridPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);

  if (!workspace) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <WorkspaceTabBar workspaceSlug={params.workspaceSlug} activeTab="grid" />
      <div className="flex-1 overflow-hidden">
        <DashboardGridView workspaceId={workspace.id} workspaceSlug={params.workspaceSlug} />
      </div>
    </div>
  );
}

"use client";

import { use } from "react";
import { Loader2 } from "lucide-react";
import { useMe, useWorkspaces } from "../../../src/hooks/useWorkspace";
import { DashboardPage } from "../../../src/components/dashboard/DashboardPage";
import { MyWorkDashboard } from "../../../src/components/my-work/MyWorkDashboard";
import { WorkspaceTabBar } from "../../../src/components/layout/WorkspaceTabBar";

export default function WorkspacePage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const { data: workspaces, isLoading } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const { data: me } = useMe();

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (!workspace) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-text-muted">Workspace not found</p>
      </div>
    );
  }

  if (workspace.isPersonal) {
    return <MyWorkDashboard />;
  }

  return (
    <div className="flex flex-col h-full">
      <WorkspaceTabBar workspaceSlug={params.workspaceSlug} activeTab="dashboard" />
      <div className="flex-1 overflow-hidden">
        <DashboardPage
          workspaceId={workspace.id}
          workspaceName={workspace.name}
          workspaceSlug={workspace.slug}
        />
      </div>
    </div>
  );
}

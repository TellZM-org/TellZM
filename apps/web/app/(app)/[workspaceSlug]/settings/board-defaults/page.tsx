"use client";

import { useParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import BoardDefaults from "../../../../../src/components/settings/BoardDefaults";

export default function BoardDefaultsPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const { data: workspace, isLoading } = useWorkspaceBySlug(params.workspaceSlug);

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
        <p className="text-sm text-text-muted">Workspace not found</p>
      </div>
    );
  }

  return <BoardDefaults workspaceId={workspace.id} />;
}

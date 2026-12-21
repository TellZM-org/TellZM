"use client";

import { Suspense } from "react";
import { useParams } from "next/navigation";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { useAllWork } from "../../../../../src/hooks/useAllWork";
import { useAllWorkStore } from "../../../../../src/stores/all-work.store";
import { CombinedTableView } from "../../../../../src/components/all-work/CombinedTableView";
import { TaskDetailPanel } from "../../../../../src/components/tasks/TaskDetailPanel";

export default function AllWorkTablePage() {
  const params = useParams<{ workspaceSlug: string }>();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
  const workspaceId = workspace?.id ?? "";
  const { filters } = useAllWorkStore();

  const { data: tree, isLoading } = useAllWork(workspaceId, {
    includeProcessTemplates: filters.showProcessTemplates,
  });

  return (
    <>
      <CombinedTableView
        workspaceSlug={params?.workspaceSlug ?? ""}
        tree={tree}
        isLoading={isLoading}
      />
      <Suspense>
        <TaskDetailPanel />
      </Suspense>
    </>
  );
}

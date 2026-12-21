"use client";

import { Suspense } from "react";
import { KanbanBoard } from "../../../../../../src/components/kanban/KanbanBoard";
import { TaskDetailPanel } from "../../../../../../src/components/tasks/TaskDetailPanel";

export default function BoardPage({
  params,
}: {
  params: { workspaceSlug: string; projectId: string };
}) {
  return (
    <>
      <KanbanBoard projectId={params.projectId} workspaceSlug={params.workspaceSlug} />
      <Suspense>
        <TaskDetailPanel />
      </Suspense>
    </>
  );
}

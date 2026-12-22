"use client";

import { Suspense, use } from "react";
import { KanbanBoard } from "../../../../../../src/components/kanban/KanbanBoard";
import { TaskDetailPanel } from "../../../../../../src/components/tasks/TaskDetailPanel";

export default function BoardPage(props: { params: Promise<{ workspaceSlug: string; projectId: string }> }) {
  const params = use(props.params);
  return (
    <>
      <KanbanBoard projectId={params.projectId} workspaceSlug={params.workspaceSlug} />
      <Suspense>
        <TaskDetailPanel />
      </Suspense>
    </>
  );
}

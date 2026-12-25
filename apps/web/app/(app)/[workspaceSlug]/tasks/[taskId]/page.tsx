"use client";

import { use } from "react";
import { TaskPage } from "../../../../../src/components/tasks/TaskPage";

export default function TaskRoute(props: { params: Promise<{ workspaceSlug: string; taskId: string }> }) {
  const { workspaceSlug, taskId } = use(props.params);
  return <TaskPage workspaceSlug={workspaceSlug} taskId={taskId} />;
}

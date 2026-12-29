"use client";

import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useDebounce } from "../../hooks/useDebounce";
import { useUpdateTask, type TaskDetailData } from "../../hooks/useTasks";
import { useMe, useWorkspaceMembers } from "../../hooks/useWorkspace";
import { ApiError } from "../../lib/api-client";
import { useRights, useViewOnly, ViewOnly, WorkAccess } from "../access/ViewOnly";
import { TiptapEditor } from "../blocks/TiptapEditor";
import { AttachmentSection } from "./AttachmentSection";
import { ChecklistSection } from "./ChecklistSection";
import { CommentThread } from "./CommentThread";
import { CrossEntitySection } from "./CrossEntitySection";
import { CustomFieldsSection } from "./CustomFieldsSection";
import { ProcessGuidanceSection } from "./ProcessGuidanceSection";
import { SubtaskSection } from "./SubtaskSection";
import { TaskFacts } from "./TaskFacts";
import { TaskHeader } from "./TaskHeader";
import { TaskLinksSection } from "./TaskLinksSection";
import { TaskWatchSection } from "./TaskWatchSection";
import { TimeTracker } from "./TimeTracker";

export type TaskDetailProps = {
  task: TaskDetailData;
  onOpenTask: (taskId: string) => void;
  /** After the task was deleted. */
  onClose: () => void;
};

/** Everything of one task, without the frame around it: in the panel beside a board, or alone on its own page. */
export function TaskDetail(props: TaskDetailProps) {
  return (
    <WorkAccess workspaceId={props.task.workspaceId}>
      <EditedByRight {...props} />
    </WorkAccess>
  );
}

/** Everything inside that changes the task asks `useViewOnly`. */
function EditedByRight(props: TaskDetailProps) {
  return (
    <ViewOnly reason={useRights().mayEditTask(props.task).reason}>
      <TaskDetailBody {...props} />
    </ViewOnly>
  );
}

function TaskDetailBody({ task, onOpenTask, onClose }: TaskDetailProps) {
  const isViewOnly = useViewOnly();
  const { data: me } = useMe();
  const { data: wsMembers = [] } = useWorkspaceMembers(task.workspaceId);
  const queryClient = useQueryClient();
  const updateTask = useUpdateTask();
  const taskId = task.id;
  const checklistItems = task.checklistItems ?? [];

  const onRefresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["task", taskId] });
  }, [queryClient, taskId]);

  // Refused: a new editor shows the text that is stored.
  const [refusals, setRefusals] = useState(0);
  const saveDescription = useDebounce((json: unknown) => {
    updateTask.mutate(
      { taskId, data: { description: json } },
      { onError: (err) => { if (err instanceof ApiError && err.status === 403) setRefusals((n) => n + 1); } },
    );
  }, 2000);

  const members = wsMembers.map((m) => ({
    userId: m.userId,
    name: m.user?.name ?? null,
    avatarUrl: m.user?.avatarUrl ?? null,
  }));

  return (
    <>
      {isViewOnly ? (
        <TaskFacts task={task} assigneeName={task.assignee ? task.assignee.name ?? "Somebody" : null} onOpenTask={onOpenTask} onClose={onClose} />
      ) : (
        <TaskHeader task={task} members={members} onOpenTask={onOpenTask} onClose={onClose} />
      )}

      <div className="border-b border-border">
        {/* The editor reads `editable` once, so each of the two is an editor of its own. */}
        <TiptapEditor
          key={isViewOnly ? "view" : `edit ${refusals}`}
          content={task.description}
          workspaceId={task.workspaceId}
          onUpdate={saveDescription}
          editable={!isViewOnly}
        />
      </div>

      <ChecklistSection taskId={taskId} items={checklistItems} onRefresh={onRefresh} />

      <ProcessGuidanceSection taskId={taskId} checklistItems={checklistItems} />

      <SubtaskSection
        taskId={taskId}
        projectId={task.projectId}
        parentSectionId={task.sectionId}
        subtasks={task.subtasks ?? []}
        onOpenSubtask={onOpenTask}
      />

      <TaskLinksSection
        taskId={taskId}
        outgoing={task.links ?? []}
        incoming={task.linkedFrom ?? []}
        onOpenTask={onOpenTask}
        onRefresh={onRefresh}
      />

      <CustomFieldsSection
        taskId={taskId}
        projectId={task.projectId}
        fields={task.access === "assignment" ? (task.project?.fields ?? []) : undefined}
      />

      <CrossEntitySection taskId={taskId} workspaceId={task.workspaceId} />

      <TaskWatchSection taskId={taskId} />

      <TimeTracker taskId={taskId} />

      <AttachmentSection taskId={taskId} attachments={task.attachments ?? []} />

      <CommentThread
        taskId={taskId}
        workspaceId={task.workspaceId}
        projectId={task.access === "assignment" ? undefined : task.projectId}
        activity={task.activityLog ?? []}
        currentUserId={me?.id ?? ""}
      />
    </>
  );
}

"use client";

import { useCallback, useState, useEffect, useRef } from "react";
import { X } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useTaskPanel } from "../../hooks/useTaskPanel";
import { useTask, useUpdateTask } from "../../hooks/useTasks";
import { useMe, useWorkspaceMembers } from "../../hooks/useWorkspace";
import { ApiError } from "../../lib/api-client";
import { useToast } from "../ui/Toast";
import { useDebounce } from "../../hooks/useDebounce";
import { useKeyboardShortcut } from "../../hooks/useKeyboardShortcut";
import { TaskHeader } from "./TaskHeader";
import { TiptapEditor } from "../blocks/TiptapEditor";
import { ChecklistSection } from "./ChecklistSection";
import { ProcessGuidanceSection } from "./ProcessGuidanceSection";
import { SubtaskSection } from "./SubtaskSection";
import { TaskLinksSection } from "./TaskLinksSection";
import { AttachmentSection } from "./AttachmentSection";
import { CommentThread } from "./CommentThread";
import { CustomFieldsSection } from "./CustomFieldsSection";
import { TimeTracker } from "./TimeTracker";
import { CrossEntitySection } from "./CrossEntitySection";
import { TaskWatchSection } from "./TaskWatchSection";

type TaskDetailPanelProps = {
  width?: number;
  taskId?: string | null;
  onClose?: () => void;
};

export function TaskDetailPanel({ width: _width, taskId: propTaskId, onClose: propOnClose }: TaskDetailPanelProps) {
  const [panelWidth, setPanelWidth] = useState(_width ?? 480);
  const { data: me } = useMe();
  useEffect(() => {
    const update = () => {
      const vw = window.innerWidth;
      setPanelWidth(vw < 768 ? vw : Math.max(_width ?? 480, Math.floor(vw * 0.5)));
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [_width]);
  const width = panelWidth;
  const panel = useTaskPanel();
  const taskId = propTaskId ?? panel.taskId;
  const isOpen = propTaskId ? !!propTaskId : panel.isOpen;
  const closeTask = propOnClose ?? panel.closeTask;
  const openTask = panel.openTask;
  const { data: task, error: taskError } = useTask(taskId ?? undefined);
  // Workspace members feed the assignee picker in TaskHeader. Called
  // unconditionally (before the early return) to keep hook order stable; the
  // query is disabled until a workspaceId is known.
  const { data: wsMembers = [] } = useWorkspaceMembers(task?.workspaceId ?? undefined);
  const queryClient = useQueryClient();
  const updateTask = useUpdateTask();
  const { toast } = useToast();
  const handledMissingRef = useRef<string | null>(null);

  // If the requested task no longer exists (deleted in another session, soft-
  // deleted, or no longer accessible), close the panel and refresh the task
  // lists so it disappears from any board/list/table view that still shows it.
  useEffect(() => {
    if (!taskId) {
      handledMissingRef.current = null;
      return;
    }
    const isMissing = taskError instanceof ApiError && taskError.status === 404;
    if (!isMissing) return;
    if (handledMissingRef.current === taskId) return;
    handledMissingRef.current = taskId;
    toast("info", "This task no longer exists. Refreshing the list…");
    void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    queryClient.removeQueries({ queryKey: ["task", taskId] });
    closeTask?.();
  }, [taskError, taskId, queryClient, closeTask, toast]);

  const onRefresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["task", taskId] });
  }, [queryClient, taskId]);

  useKeyboardShortcut("escape", closeTask);

  const debouncedSaveDescription = useDebounce((json: unknown) => {
    if (!taskId) return;
    updateTask.mutate({ taskId, data: { description: json } });
  }, 2000);

  const handleDescriptionUpdate = useCallback(
    (json: unknown) => {
      debouncedSaveDescription(json);
    },
    [debouncedSaveDescription],
  );

  if (!isOpen || !task) return null;

  // The API returns a full task detail with relations, but the Task type is narrow.
  // Cast to Record to access extended fields until shared-types is updated.
  const detail = task as unknown as Record<string, unknown>;
  const subtasks = (detail["subtasks"] as Record<string, unknown>[] | undefined) ?? [];
  const checklistItems = (detail["checklistItems"] as { id: string; title: string; isCompleted: boolean; isRecurring: boolean; sortOrder: number; mandatory?: boolean }[] | undefined) ?? [];
  const activityLog = (detail["activityLog"] as { id: string; type: string; before: unknown; after: unknown; actorId: string | null; createdAt: string }[] | undefined) ?? [];
  const outgoingLinks = (detail["links"] as { id: string; linkType: string; target: { id: string; title: string } }[] | undefined) ?? [];
  const incomingLinks = (detail["linkedFrom"] as { id: string; linkType: string; source: { id: string; title: string } }[] | undefined) ?? [];
  const attachments = (detail["attachments"] as { id: string; name: string; url: string; mimeType: string; sizeBytes: number }[] | undefined) ?? [];

  // Shape workspace members for the assignee MemberPicker.
  const memberData = wsMembers.map((m) => ({
    userId: m.userId,
    name: m.user?.name ?? null,
    avatarUrl: m.user?.avatarUrl ?? null,
  }));

  return (
    <>
      {/* Backdrop — click outside the panel to close it. */}
      <div
        className="fixed inset-0 z-30 bg-black/30"
        onClick={closeTask}
        aria-hidden="true"
      />

      <div
        className="fixed top-0 right-0 h-full bg-surface border-l border-border shadow-2xl z-40 flex flex-col overflow-hidden"
        style={{
          width,
          transform: isOpen ? "translateX(0)" : `translateX(${width}px)`,
          transition: "transform 200ms ease-out",
        }}
      >
        {/* Always-visible top bar with the close button — sits outside the
         *  scrollable region so it never disappears as the user scrolls. */}
        <div className="flex items-center justify-end px-3 py-2 border-b border-border bg-surface shrink-0">
          <button
            onClick={closeTask}
            className="p-1 rounded-md text-text-muted hover:text-text hover:bg-surface-2"
            aria-label="Close task"
          >
            <X size={18} />
          </button>
        </div>

        {/* Scrollable content */}
        <div className="flex-1 overflow-y-auto">
        <TaskHeader task={task} members={memberData} />

        {/* Description editor */}
        <div className="border-b border-border">
          <TiptapEditor
            content={task.description}
            workspaceId={task.workspaceId ?? undefined}
            onUpdate={handleDescriptionUpdate}
          />
        </div>

        <ChecklistSection
          taskId={taskId ?? ""}
          items={checklistItems}
          onRefresh={onRefresh}
        />

        {taskId && <ProcessGuidanceSection taskId={taskId} checklistItems={checklistItems} />}

        <SubtaskSection
          taskId={taskId ?? ""}
          projectId={task.projectId ?? ""}
          parentSectionId={(task.sectionId as string | null) ?? null}
          subtasks={subtasks}
          onOpenSubtask={openTask}
        />

        <TaskLinksSection
          taskId={taskId ?? ""}
          outgoing={outgoingLinks}
          incoming={incomingLinks}
          onOpenTask={openTask}
          onRefresh={onRefresh}
        />

        <CustomFieldsSection
          key={taskId ?? ""}
          taskId={taskId ?? ""}
          projectId={task.projectId ?? ""}
        />

        {taskId && task.workspaceId && (
          <CrossEntitySection taskId={taskId} workspaceId={task.workspaceId} />
        )}

        {taskId && <TaskWatchSection taskId={taskId} />}

        <TimeTracker taskId={taskId ?? ""} />

        <AttachmentSection taskId={taskId ?? undefined} attachments={attachments} />

        <CommentThread
          taskId={taskId ?? ""}
          workspaceId={task.workspaceId}
          activity={activityLog}
          currentUserId={me?.id ?? ""}
        />
      </div>
      </div>
    </>
  );
}

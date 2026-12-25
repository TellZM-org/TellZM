"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useKeyboardShortcut } from "../../hooks/useKeyboardShortcut";
import { useTaskPanel } from "../../hooks/useTaskPanel";
import { isTaskUnavailable, useTask } from "../../hooks/useTasks";
import { useToast } from "../ui/Toast";
import { TaskDetail } from "./TaskDetail";
import { TASK_UNAVAILABLE } from "./TaskUnavailable";

type TaskDetailPanelProps = {
  width?: number;
  taskId?: string | null;
  onClose?: () => void;
};

export function TaskDetailPanel({ width: minWidth = 480, taskId: propTaskId, onClose: propOnClose }: TaskDetailPanelProps) {
  const [width, setWidth] = useState(minWidth);
  useEffect(() => {
    const update = () => {
      const vw = window.innerWidth;
      setWidth(vw < 768 ? vw : Math.max(minWidth, Math.floor(vw * 0.5)));
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [minWidth]);
  const panel = useTaskPanel();
  const taskId = propTaskId ?? panel.taskId;
  const closeTask = propOnClose ?? panel.closeTask;
  const { data: task, error: taskError } = useTask(taskId ?? undefined);
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const handledMissingRef = useRef<string | null>(null);

  // The task was deleted, or it closed to this person: close the panel and refresh the lists, so that it disappears
  // from any board, list or table that still shows it.
  useEffect(() => {
    if (!taskId) {
      handledMissingRef.current = null;
      return;
    }
    if (!isTaskUnavailable(taskError) || handledMissingRef.current === taskId) return;
    handledMissingRef.current = taskId;
    toast("info", TASK_UNAVAILABLE);
    void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    queryClient.removeQueries({ queryKey: ["task", taskId] });
    closeTask();
  }, [taskError, taskId, queryClient, closeTask, toast]);

  useKeyboardShortcut("escape", closeTask);

  if (!taskId || !task) return null;

  return (
    <>
      {/* Backdrop — click outside the panel to close it. */}
      <div className="fixed inset-0 z-30 bg-black/30" onClick={closeTask} aria-hidden="true" />

      <div
        className="fixed top-0 right-0 h-full bg-surface border-l border-border shadow-2xl z-40 flex flex-col overflow-hidden"
        style={{ width }}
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

        {/* A key, so that nothing typed for one task is kept for the next. */}
        <div className="flex-1 overflow-y-auto">
          <TaskDetail key={task.id} task={task} onOpenTask={panel.openTask} onClose={closeTask} />
        </div>
      </div>
    </>
  );
}

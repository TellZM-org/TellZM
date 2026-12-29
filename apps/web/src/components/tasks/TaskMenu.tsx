"use client";

import { useParams } from "next/navigation";
import { MoreHorizontal, Copy, Trash2, CopyPlus } from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useQueryClient } from "@tanstack/react-query";
import { taskPath } from "@axon/shared-types";
import { useDeleteTask, type TaskDetailData } from "../../hooks/useTasks";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { ApiError, api } from "../../lib/api-client";
import { useRights } from "../access/ViewOnly";
import { useToast } from "../ui/Toast";

type TaskMenuProps = {
  task: TaskDetailData;
  onOpenTask: (taskId: string) => void;
  /** After the task was deleted. */
  onClose: () => void;
};

/** The "..." of a task. Each entry has its own right (spec 088), so it is there also for somebody who may not edit the task. */
export function TaskMenu({ task, onOpenTask, onClose }: TaskMenuProps) {
  const taskId = task.id;
  const rights = useRights();
  const params = useParams<{ workspaceSlug?: string }>();
  const companySlug = useCompanySlug();
  const deleteTask = useDeleteTask();
  const queryClient = useQueryClient();
  const { toast } = useToast();
  // The project of a task that is only assigned is closed: there is no place for a copy.
  const mayDuplicate = rights.mayCreateTask.allowed && task.access !== "assignment";
  const mayDelete = rights.mayDeleteTask(task).allowed;

  const handleDelete = () => {
    if (!window.confirm(`Delete "${task.title}"? Subtasks, comments, checklist items and attachments will be deleted with it. You can restore from Trash within 30 days.`)) {
      return;
    }
    deleteTask.mutate(taskId, {
      onSuccess: () => {
        toast("success", "Task deleted — restore from Trash within 30 days");
        onClose();
      },
      onError: (err: unknown) => toast("error", err instanceof ApiError ? err.message : "Failed to delete task"),
    });
  };

  const handleDuplicate = async () => {
    try {
      const dupe = await api.post<{ id: string }>(`/tasks/${taskId}/duplicate`, {});
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
      toast("success", "Task duplicated");
      // Open the new task so the user lands in its detail panel.
      if (dupe?.id) onOpenTask(dupe.id);
    } catch (err) {
      toast("error", err instanceof ApiError ? err.message : "Failed to duplicate");
    }
  };

  const handleCopyLink = async () => {
    try {
      const path = params?.workspaceSlug ? taskPath(params.workspaceSlug, taskId, companySlug) : window.location.pathname;
      await navigator.clipboard.writeText(`${window.location.origin}${path}`);
      toast("success", "Link copied to clipboard");
    } catch {
      toast("error", "Could not copy link");
    }
  };

  const entry = "flex items-center gap-2 px-2 py-1.5 text-sm rounded-md hover:bg-surface-2 cursor-pointer outline-none";
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button type="button" aria-label="More actions" className="p-1 rounded text-text-muted hover:text-text hover:bg-surface-2 ml-auto">
          <MoreHorizontal size={16} />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content className="bg-surface border border-border rounded-lg shadow-lg p-1 z-50 w-48" sideOffset={4} align="end">
          {mayDuplicate && (
            <DropdownMenu.Item onSelect={() => { void handleDuplicate(); }} className={`${entry} text-text`}>
              <CopyPlus size={14} /> Duplicate
            </DropdownMenu.Item>
          )}
          <DropdownMenu.Item onSelect={() => { void handleCopyLink(); }} className={`${entry} text-text`}>
            <Copy size={14} /> Copy link
          </DropdownMenu.Item>
          {mayDelete && (
            <>
              <DropdownMenu.Separator className="h-px bg-border my-1" />
              <DropdownMenu.Item onSelect={handleDelete} className={`${entry} text-danger`}>
                <Trash2 size={14} /> Delete
              </DropdownMenu.Item>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

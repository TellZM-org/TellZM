"use client";

import { useState, useRef, useEffect } from "react";
import { useCreateTask } from "../../hooks/useTasks";
import { useTaskPanel } from "../../hooks/useTaskPanel";
import { useToast } from "../ui/Toast";
import { errorText } from "../../lib/api-client";

type AddTaskInlineGroupedProps = {
  projectId: string;
  columnKey: string;
  groupBy: string;
  onAdd: (columnKey: string, title: string) => {
    title: string;
    status?: string;
    priority?: string;
    assigneeId?: string | null;
    sectionId?: string;
  };
  onClose: () => void;
};

export function AddTaskInlineGrouped({
  projectId,
  columnKey,
  groupBy,
  onAdd,
  onClose,
}: AddTaskInlineGroupedProps) {
  const [title, setTitle] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const createTask = useCreateTask(projectId);
  const { openTask } = useTaskPanel();
  const { toast } = useToast();

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = () => {
    const trimmed = title.trim();
    if (!trimmed) return;

    const taskData = onAdd(columnKey, trimmed);
    // The field closes at once, so this component is gone when the answer comes. React Query drops the
    // callbacks of `mutate` for an unmounted component; the promise of `mutateAsync` still settles.
    createTask.mutateAsync(taskData).then(
      (task) => openTask(task.id),
      (err: unknown) => {
        toast(
          "error",
          errorText(err, "The task could not be created. Try again."),
        );
      },
    );
    setTitle("");
    onClose();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleSubmit();
    } else if (e.key === "Escape") {
      onClose();
    }
  };

  return (
    <div className="p-2">
      <input
        maxLength={500}
        ref={inputRef}
        type="text"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={() => {
          if (!title.trim()) onClose();
        }}
        placeholder="Task title..."
        className="w-full px-3 py-2 text-sm bg-surface border border-border rounded-lg text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
      />
    </div>
  );
}

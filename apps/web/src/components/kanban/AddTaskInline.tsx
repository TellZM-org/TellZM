"use client";

import { useState, useRef, useEffect } from "react";
import { useCreateTask } from "../../hooks/useTasks";
import { useTaskPanel } from "../../hooks/useTaskPanel";

type AddTaskInlineProps = {
  projectId: string;
  sectionId: string;
  onClose: () => void;
};

export function AddTaskInline({ projectId, sectionId, onClose }: AddTaskInlineProps) {
  const [title, setTitle] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const createTask = useCreateTask(projectId);
  const { openTask } = useTaskPanel();

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = () => {
    const trimmed = title.trim();
    if (!trimmed) return;

    createTask.mutate(
      { sectionId, title: trimmed, status: "todo" },
      { onSuccess: (task) => openTask(task.id) },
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
        ref={inputRef}
        type="text"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={onClose}
        placeholder="Task title..."
        className="w-full px-3 py-2 text-sm bg-surface border border-border rounded-lg text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
      />
    </div>
  );
}

"use client";

import { useState, useRef, useEffect } from "react";

type Task = {
  id: string;
  title: string;
  status: string;
  priority: string;
  assigneeId?: string;
  dueDate?: string;
};

type Props = {
  task: Task;
  field: "title" | "status" | "priority" | "assignee" | "dueDate";
  onCommit: (field: string, value: unknown) => void;
};

const STATUS_OPTIONS = ["todo", "in_progress", "done", "cancelled"];
const PRIORITY_OPTIONS = ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"];

const base =
  "w-full bg-transparent text-sm text-text px-2 py-1 outline-none border border-transparent focus:border-accent focus:bg-surface-2 rounded";

export function InlineTaskEditor({ task, field, onCommit }: Props) {
  const ref = useRef<HTMLInputElement | HTMLSelectElement>(null);
  const [local, setLocal] = useState<string>("");

  useEffect(() => {
    if (field === "title") setLocal(task.title ?? "");
    else if (field === "status") setLocal(task.status ?? "todo");
    else if (field === "priority") setLocal(task.priority ?? "NONE");
    else if (field === "assignee") setLocal(task.assigneeId ?? "");
    else if (field === "dueDate") setLocal(task.dueDate ?? "");
  }, [task, field]);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") onCommit(field, local);
    if (e.key === "Escape") onCommit(field, undefined);
  };

  switch (field) {
    case "title":
      return (
        <input
          ref={ref as React.RefObject<HTMLInputElement>}
          type="text"
          value={local}
          onChange={(e) => setLocal(e.target.value)}
          onBlur={() => onCommit(field, local)}
          onKeyDown={handleKeyDown}
          className={base}
        />
      );

    case "status":
      return (
        <select
          ref={ref as React.RefObject<HTMLSelectElement>}
          value={local}
          onChange={(e) => {
            setLocal(e.target.value);
            onCommit(field, e.target.value);
          }}
          onBlur={() => onCommit(field, local)}
          className={`${base} bg-surface`}
        >
          {STATUS_OPTIONS.map((opt) => (
            <option key={opt} value={opt}>
              {opt.replace("_", " ")}
            </option>
          ))}
        </select>
      );

    case "priority":
      return (
        <select
          ref={ref as React.RefObject<HTMLSelectElement>}
          value={local}
          onChange={(e) => {
            setLocal(e.target.value);
            onCommit(field, e.target.value);
          }}
          onBlur={() => onCommit(field, local)}
          className={`${base} bg-surface`}
        >
          {PRIORITY_OPTIONS.map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      );

    case "assignee":
      return (
        <input
          ref={ref as React.RefObject<HTMLInputElement>}
          type="text"
          value={local}
          placeholder="User ID"
          onChange={(e) => setLocal(e.target.value)}
          onBlur={() => onCommit(field, local || null)}
          onKeyDown={handleKeyDown}
          className={base}
        />
      );

    case "dueDate":
      return (
        <input
          ref={ref as React.RefObject<HTMLInputElement>}
          type="date"
          value={local}
          onChange={(e) => setLocal(e.target.value)}
          onBlur={() => onCommit(field, local || null)}
          onKeyDown={handleKeyDown}
          className={base}
        />
      );
  }
}

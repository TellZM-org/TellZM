"use client";

import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Calendar, CheckSquare, Check } from "lucide-react";
import { useRights } from "../access/ViewOnly";

type TaskRecord = Record<string, unknown>;

const PRIORITY_COLORS: Record<string, string> = {
  URGENT: "bg-priority-urgent",
  HIGH: "bg-priority-high",
  MEDIUM: "bg-priority-medium",
  LOW: "bg-priority-low",
  NONE: "bg-priority-none",
};

type CustomFieldValue = { customFieldId: string; value: unknown };

type VisibleCustomField = { id: string; name: string; type: string };

type TaskCardProps = {
  task: TaskRecord;
  onClick?: (taskId: string) => void;
  visibleCustomFields?: VisibleCustomField[];
  selectMode?: boolean;
  selected?: boolean;
  onToggleSelect?: (taskId: string) => void;
};

function formatValue(val: unknown, type: string): string {
  if (val === null || val === undefined) return "";
  switch (type) {
    case "DATE": {
      const d = new Date(val as string);
      if (isNaN(d.getTime())) return String(val);
      return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    }
    case "CHECKBOX":
      return val ? "Yes" : "No";
    case "MULTI_SELECT":
      if (Array.isArray(val)) return val.join(", ");
      return String(val);
    case "NUMBER":
      return String(val);
    case "SELECT":
    case "TEXT":
    case "URL":
    case "PERSON":
    default:
      return String(val);
  }
}

export function TaskCard({
  task,
  onClick,
  visibleCustomFields,
  selectMode = false,
  selected = false,
  onToggleSelect,
}: TaskCardProps) {
  const isFixed = !useRights().mayEditTask(task).allowed || selectMode;
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: task["id"] as string,
    data: { type: "TASK", task },
    // Also a card that stays where it is can have another one put beside it.
    disabled: { draggable: isFixed, droppable: false },
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
  };

  const taskId = task["id"] as string;
  const priority = (task["priority"] as string) ?? "NONE";
  const title = (task["title"] as string) ?? "";
  const dueDate = task["dueDate"] as string | null;
  const assignee = task["assignee"] as { name?: string; avatarUrl?: string } | null;
  const tags = (task["tags"] as { tag: { name: string; color: string } }[] | undefined) ?? [];
  const checklistCount = (task["_count"] as { checklistItems?: number } | undefined)?.checklistItems ?? 0;
  const customValues = task["customValues"] as CustomFieldValue[] | undefined;

  const handleClick = (e: React.MouseEvent) => {
    if (isDragging) return;
    e.stopPropagation();
    if (selectMode) {
      onToggleSelect?.(taskId);
      return;
    }
    onClick?.(taskId);
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...(isFixed ? {} : attributes)}
      {...(isFixed ? {} : listeners)}
      tabIndex={0}
      role="button"
      onClick={handleClick}
      className={`relative bg-surface-2 border rounded-lg p-3 transition-shadow hover:shadow-md ${
        isFixed ? "cursor-pointer" : "cursor-grab active:cursor-grabbing"
      } ${
        selected
          ? "border-accent ring-2 ring-accent/40"
          : isDragging
          ? "border-dashed border-accent"
          : "border-border"
      }`}
    >
      {/* Select checkbox */}
      {selectMode && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect?.(taskId);
          }}
          className={`absolute top-2 left-2 w-4 h-4 rounded border flex items-center justify-center transition-colors ${
            selected
              ? "bg-accent border-accent"
              : "bg-surface border-border hover:border-accent"
          }`}
          aria-label={selected ? "Deselect task" : "Select task"}
        >
          {selected && <Check size={10} className="text-white" />}
        </button>
      )}

      {/* Title + priority */}
      <div className={`flex items-start gap-2 ${selectMode ? "pl-5" : ""}`}>
        <div className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${PRIORITY_COLORS[priority] ?? "bg-priority-none"}`} />
        <p className="text-sm text-text line-clamp-2 flex-1">{title}</p>
      </div>

      {/* Tags */}
      {tags.length > 0 && (
        <div className={`flex flex-wrap gap-1 mt-2 ${selectMode ? "pl-5" : ""}`}>
          {tags.map((t, i) => (
            <span
              key={i}
              className="px-1.5 py-0.5 text-[10px] rounded-full font-medium"
              style={{ backgroundColor: t.tag.color + "30", color: t.tag.color }}
            >
              {t.tag.name}
            </span>
          ))}
        </div>
      )}

      {/* Custom field values */}
      {visibleCustomFields && visibleCustomFields.length > 0 && (
        <div className={`flex flex-wrap gap-1 mt-2 ${selectMode ? "pl-5" : ""}`}>
          {visibleCustomFields.map((field) => {
            const val = customValues?.find((v) => v.customFieldId === field.id)?.value;
            if (val === null || val === undefined || val === "") return null;
            if (Array.isArray(val) && val.length === 0) return null;
            return (
              <span
                key={field.id}
                className="text-[10px] text-text-muted bg-surface px-1.5 py-0.5 rounded border border-border"
                title={field.name}
              >
                <span className="opacity-70">{field.name}:</span>{" "}
                {formatValue(val, field.type)}
              </span>
            );
          })}
        </div>
      )}

      {/* Footer: due date, checklist, assignee */}
      <div className={`flex items-center justify-between mt-2 text-xs text-text-muted ${selectMode ? "pl-5" : ""}`}>
        <div className="flex items-center gap-3">
          {dueDate && (
            <span className="flex items-center gap-1">
              <Calendar size={12} />
              {new Date(dueDate).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
            </span>
          )}
          {checklistCount > 0 && (
            <span className="flex items-center gap-1">
              <CheckSquare size={12} />
              {checklistCount}
            </span>
          )}
        </div>
        {assignee && (
          <div className="w-6 h-6 rounded-full bg-accent flex items-center justify-center text-white text-[10px] font-bold">
            {(assignee.name ?? "?")[0]?.toUpperCase()}
          </div>
        )}
      </div>
    </div>
  );
}

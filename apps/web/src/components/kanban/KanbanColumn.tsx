"use client";

import { useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { Plus, MoreHorizontal, GripVertical } from "lucide-react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useViewOnly } from "../access/ViewOnly";
import { TaskCard } from "./TaskCard";
import { AddTaskInline } from "./AddTaskInline";

type TaskRecord = Record<string, unknown>;

type VisibleCustomField = { id: string; name: string; type: string };

type Milestone = { id: string; name: string; color: string | null; parentSectionId: string | null };

type KanbanColumnProps = {
  section: { id: string; name: string; color: string | null };
  tasks: TaskRecord[];
  /** Milestones (sub-sections) that belong to this top-level section.
   *  Each renders as a small nested box below the column's direct tasks. */
  milestones?: Milestone[];
  getTasksForMilestone?: (milestoneId: string) => TaskRecord[];
  projectId: string;
  onTaskClick?: (taskId: string) => void;
  visibleCustomFields?: VisibleCustomField[];
  selectMode?: boolean;
  selectedIds?: Set<string>;
  onToggleSelect?: (taskId: string) => void;
  /** When provided, render a grip-style drag handle on the column header
   *  that hands the dnd-kit listeners back up to a parent SortableContext
   *  so the column itself can be reordered. */
  columnDragHandleProps?: React.HTMLAttributes<HTMLButtonElement>;
  /** Hide the "add task" affordance — used by the synthetic "No section"
   *  column, whose section id isn't a real section to create tasks against. */
  hideAddButton?: boolean;
};

export function KanbanColumn({
  section,
  tasks,
  milestones = [],
  getTasksForMilestone,
  projectId,
  onTaskClick,
  visibleCustomFields,
  selectMode = false,
  selectedIds,
  onToggleSelect,
  columnDragHandleProps,
  hideAddButton = false,
}: KanbanColumnProps) {
  const isViewOnly = useViewOnly();
  const [isAdding, setIsAdding] = useState(false);

  const { setNodeRef, isOver } = useDroppable({
    id: `column-${section.id}`,
    data: { type: "COLUMN", sectionId: section.id },
  });

  // SortableContext items include both direct task ids AND milestone ids so
  // milestones can be reordered alongside tasks within the column.
  const taskIds = tasks.map((t) => t["id"] as string);
  const milestoneIds = milestones.map((m) => m.id);
  const sortableIds = [...taskIds, ...milestoneIds];

  return (
    <div
      data-guide="board-section"
      className={`flex flex-col w-72 shrink-0 rounded-lg transition-colors ${
        isOver ? "bg-accent/10 border-accent" : "bg-surface"
      }`}
    >
      {/* Column header */}
      <div className="flex items-center justify-between px-3 py-2">
        <div className="flex items-center gap-2">
          {columnDragHandleProps && !isViewOnly && (
            <button
              type="button"
              {...columnDragHandleProps}
              className="cursor-grab touch-none text-text-muted/60 hover:text-text shrink-0"
              aria-label="Drag column to reorder"
              title="Drag to reorder column"
            >
              <GripVertical size={14} />
            </button>
          )}
          <div
            className="w-3 h-3 rounded-full"
            style={{ backgroundColor: section.color ?? "var(--color-text-muted)" }}
          />
          <h3 className="text-sm font-semibold text-text">{section.name}</h3>
          <span className="text-xs text-text-muted bg-surface-2 px-1.5 py-0.5 rounded-full">
            {tasks.length}
          </span>
        </div>
        {!hideAddButton && !isViewOnly && (
          <div className="flex items-center gap-1">
            <button
              onClick={() => setIsAdding(true)}
              aria-label={`Add a task to ${section.name}`}
              data-guide="add-task"
              className="p-1 rounded text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
            >
              <Plus size={16} />
            </button>
            <button className="p-1 rounded text-text-muted hover:text-text hover:bg-surface-2 transition-colors">
              <MoreHorizontal size={16} />
            </button>
          </div>
        )}
      </div>

      {/* Task list */}
      <div ref={setNodeRef} className="flex-1 px-2 pb-2 space-y-2 min-h-[100px] overflow-y-auto">
        <SortableContext items={sortableIds} strategy={verticalListSortingStrategy}>
          {tasks.map((task) => {
            const id = task["id"] as string;
            return (
              <TaskCard
                key={id}
                task={task}
                onClick={onTaskClick}
                visibleCustomFields={visibleCustomFields}
                selectMode={selectMode}
                selected={selectedIds?.has(id) ?? false}
                onToggleSelect={onToggleSelect}
              />
            );
          })}
        </SortableContext>

        {tasks.length === 0 && !isAdding && (
          <div className="flex items-center justify-center h-20 text-xs text-text-muted">
            No tasks
          </div>
        )}

        {isAdding && (
          <AddTaskInline
            projectId={projectId}
            sectionId={section.id}
            onClose={() => setIsAdding(false)}
          />
        )}

        {/* Milestones — sub-section boxes nested inside this column. */}
        {milestones.map((m) => (
          <MilestoneBox
            key={m.id}
            milestone={m}
            tasks={getTasksForMilestone?.(m.id) ?? []}
            onTaskClick={onTaskClick}
            visibleCustomFields={visibleCustomFields}
            selectMode={selectMode}
            selectedIds={selectedIds}
            onToggleSelect={onToggleSelect}
          />
        ))}
      </div>
    </div>
  );
}

function MilestoneBox({
  milestone,
  tasks,
  onTaskClick,
  visibleCustomFields,
  selectMode,
  selectedIds,
  onToggleSelect,
}: {
  milestone: Milestone;
  tasks: TaskRecord[];
  onTaskClick?: (taskId: string) => void;
  visibleCustomFields?: VisibleCustomField[];
  selectMode?: boolean;
  selectedIds?: Set<string>;
  onToggleSelect?: (taskId: string) => void;
}) {
  const isViewOnly = useViewOnly();
  // Outer: sortable wrapper so milestone boxes can be reordered (and
  // eventually moved across columns) via the same DnD pipeline as columns.
  // data.type "section" + kind "milestone" lets the kanban onDragEnd dispatch
  // to computeSectionReorder.
  const {
    attributes,
    listeners,
    setNodeRef: setSortableNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: milestone.id,
    disabled: isViewOnly,
    data: { type: "section", kind: "milestone", parentSectionId: milestone.parentSectionId },
  });

  // Inner: separate droppable for task drops — keyed under a different id
  // so dnd-kit can tell "task dropped on milestone" apart from
  // "milestone is the drag target".
  const { setNodeRef: setDroppableNodeRef, isOver } = useDroppable({
    id: `milestone-${milestone.id}`,
    data: { type: "MILESTONE", milestoneId: milestone.id },
  });
  const taskIds = tasks.map((t) => t["id"] as string);
  return (
    <div
      ref={setSortableNodeRef}
      {...attributes}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
      }}
      className={`mt-2 rounded-md border ${
        isOver ? "border-accent bg-accent/10" : "border-border bg-surface-2/40"
      } p-2`}
    >
      <div ref={setDroppableNodeRef}>
      <div className="flex items-center gap-2 mb-1.5">
        {!isViewOnly && (
          <button
            type="button"
            {...(listeners ?? {})}
            className="cursor-grab touch-none text-text-muted/60 hover:text-text shrink-0"
            aria-label="Drag milestone to reorder"
            title="Drag to reorder milestone"
          >
            <GripVertical size={11} />
          </button>
        )}
        <span
          className="h-2 w-2 rounded-sm shrink-0"
          style={{ backgroundColor: milestone.color ?? "var(--color-text-muted)" }}
        />
        <span className="text-[11px] uppercase tracking-wider text-text-muted truncate flex-1">
          {milestone.name}
        </span>
        <span className="text-[10px] text-text-muted">{tasks.length}</span>
      </div>
      <div className="space-y-1.5">
        <SortableContext items={taskIds} strategy={verticalListSortingStrategy}>
          {tasks.map((task) => {
            const id = task["id"] as string;
            return (
              <TaskCard
                key={id}
                task={task}
                onClick={onTaskClick}
                visibleCustomFields={visibleCustomFields}
                selectMode={selectMode}
                selected={selectedIds?.has(id) ?? false}
                onToggleSelect={onToggleSelect}
              />
            );
          })}
        </SortableContext>
        {tasks.length === 0 && (
          <div className="text-[10px] text-text-muted text-center py-1">No tasks</div>
        )}
      </div>
      </div>
    </div>
  );
}

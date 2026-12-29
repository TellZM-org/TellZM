"use client";

import { useState, useCallback, type ReactNode } from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  KeyboardSensor,
  TouchSensor,
  useDroppable,
  useSensors,
  useSensor,
  type DragStartEvent,
  type DragEndEvent,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { ChevronLeft, Plus } from "lucide-react";
import { useGroupedTasks } from "../../hooks/useGroupedTasks";
import { useMoveTaskMutation, useUpdateTask } from "../../hooks/useTasks";
import { useUpdateFieldValue } from "../../hooks/useCustomFields";
import { TaskCard } from "./TaskCard";
import { AddTaskInlineGrouped } from "./AddTaskInlineGrouped";
import { TaskCardGhost } from "./TaskCardGhost";
import { kanbanCollisionDetection } from "../../lib/dnd/collisionDetection";
import { dropPlace } from "../../lib/dnd/dropPlace";
import { useRights } from "../access/ViewOnly";

type TaskRecord = Record<string, unknown>;

type Section = { id: string; name: string; color: string | null };
type Member = { id: string; userId: string; user: { id: string; name: string | null; email: string } };
type CustomField = { id: string; name: string; type: string; config: Record<string, unknown> | null };

type GroupedBoardProps = {
  tasks: TaskRecord[];
  groupBy: string;
  sections: Section[];
  members: Member[];
  customFields: CustomField[];
  hideEmptyColumns: boolean;
  viewId: string;
  projectId: string;
  defaultSectionId: string | null;
  onTaskClick?: (taskId: string) => void;
};

/** Takes a card also where no other card is. */
function ColumnBody({ columnKey, children }: { columnKey: string; children: ReactNode }) {
  const { setNodeRef } = useDroppable({ id: `group:${columnKey}`, data: { type: "GROUPED_COLUMN", columnKey } });
  return (
    <div ref={setNodeRef} className="flex-1 px-2 pb-2 space-y-2 min-h-[100px] overflow-y-auto">
      {children}
    </div>
  );
}

export function GroupedBoard({
  tasks,
  groupBy,
  sections,
  members,
  customFields,
  hideEmptyColumns,
  viewId,
  projectId,
  defaultSectionId,
  onTaskClick,
}: GroupedBoardProps) {
  const rights = useRights();
  const [activeTask, setActiveTask] = useState<TaskRecord | null>(null);
  const [addingTaskColumn, setAddingTaskColumn] = useState<string | null>(null);
  const [collapsedColumns, setCollapsedColumns] = useState<Set<string>>(() => {
    if (typeof window === "undefined") return new Set();
    const saved = localStorage.getItem(`board_collapsed_${viewId}_${groupBy}`);
    if (saved) {
      try {
        return new Set(JSON.parse(saved) as string[]);
      } catch {
        return new Set();
      }
    }
    return new Set();
  });

  const updateTask = useUpdateTask();
  const moveTask = useMoveTaskMutation();
  const cfFieldId = groupBy.startsWith("cf_") ? groupBy.slice(3) : "";
  const updateFieldValue = useUpdateFieldValue(cfFieldId);

  const { columns, groups, config } = useGroupedTasks({
    tasks,
    groupBy,
    sections,
    members,
    customFields,
  });

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
    useSensor(TouchSensor, { activationConstraint: { distance: 10 } }),
  );

  const toggleCollapse = useCallback(
    (colKey: string) => {
      setCollapsedColumns((prev) => {
        const next = new Set(prev);
        if (next.has(colKey)) {
          next.delete(colKey);
        } else {
          next.add(colKey);
        }
        localStorage.setItem(
          `board_collapsed_${viewId}_${groupBy}`,
          JSON.stringify([...next]),
        );
        return next;
      });
    },
    [viewId, groupBy],
  );

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const data = event.active.data.current as { type?: string; task?: TaskRecord } | undefined;
    if (data?.type === "TASK" && data.task) {
      setActiveTask(data.task);
    }
  }, []);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      setActiveTask(null);

      if (!over) return;

      const taskId = active.id as string;
      if (over.id === taskId) return; // put down where it was
      const task = tasks.find((t) => t["id"] === taskId);
      if (!task) return;

      let targetColumnKey: string | null = null;

      const overData = over.data.current as { type?: string; columnKey?: string; task?: TaskRecord } | undefined;
      if (overData?.type === "GROUPED_COLUMN") {
        targetColumnKey = overData.columnKey ?? null;
      } else if (overData?.type === "TASK") {
        const overTask = overData.task;
        targetColumnKey = config.getTaskColumn(overTask ?? {}) ?? null;
      }

      if (targetColumnKey) {
        const cards = (groups.get(targetColumnKey) ?? []).map((t) => t["id"] as string);
        const nextTo = dropPlace(event, cards);
        const staysInColumn = config.getTaskColumn(task) === targetColumnKey;
        const payload = staysInColumn ? {} : config.getUpdatePayload(targetColumnKey);
        // Given to somebody else, the task may be out of reach at once: its place in the new column would be refused.
        if (nextTo && rights.mayEditTask({ ...task, ...payload }).allowed) moveTask.mutate({ taskId, nextTo });
        if (staysInColumn) return;

        if (groupBy.startsWith("cf_")) {
          updateFieldValue.mutate({
            values: [{ taskId, value: targetColumnKey === "_none" ? null : targetColumnKey }],
          });
        } else {
          updateTask.mutate({
            taskId,
            data: payload as { title?: string; description?: unknown; status?: string; priority?: string; assigneeId?: string | null; dueDate?: string | null; sectionId?: string },
          });
        }
      }
    },
    [tasks, groups, config, groupBy, moveTask, updateTask, updateFieldValue, rights],
  );

  const handleAddTask = useCallback(
    (columnKey: string, title: string) => {
      const payload = config.getUpdatePayload(columnKey);
      const baseData: {
        title: string;
        status?: string;
        priority?: string;
        assigneeId?: string | null;
        sectionId?: string;
      } = { title };

      if (groupBy === "section") {
        baseData.sectionId = columnKey;
        baseData.status = "todo";
      } else if (groupBy === "status") {
        baseData.status = columnKey;
        if (defaultSectionId) baseData.sectionId = defaultSectionId;
      } else if (groupBy === "priority") {
        baseData.priority = columnKey;
        baseData.status = "todo";
        if (defaultSectionId) baseData.sectionId = defaultSectionId;
      } else if (groupBy === "assignee") {
        if (columnKey !== "_unassigned") baseData.assigneeId = columnKey;
        baseData.status = "todo";
        if (defaultSectionId) baseData.sectionId = defaultSectionId;
      }

      setAddingTaskColumn(null);
      return baseData;
    },
    [groupBy, config, defaultSectionId],
  );

  const visibleColumns = hideEmptyColumns
    ? columns.filter((col) => {
        const group = groups.get(col.key);
        return group ? group.length > 0 : false;
      })
    : columns;

  return (
    <div className="flex gap-4 p-4 h-full overflow-x-auto">
      <DndContext
        sensors={sensors}
        collisionDetection={kanbanCollisionDetection}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
      >
        {visibleColumns.map((col) => {
          const columnTasks = groups.get(col.key) ?? [];
          const isCollapsed = collapsedColumns.has(col.key);
          const isAdding = addingTaskColumn === col.key;

          if (isCollapsed) {
            return (
              <div
                key={col.key}
                className="flex flex-col items-center w-10 shrink-0 py-3 rounded-lg bg-surface border border-border cursor-pointer hover:bg-surface-2 transition-colors"
                onClick={() => toggleCollapse(col.key)}
                title={col.label}
              >
                <span
                  className="text-xs font-medium text-text-muted"
                  style={{ writingMode: "vertical-rl", transform: "rotate(180deg)" }}
                >
                  {col.label}
                </span>
                <div className="w-5 h-5 rounded-full bg-surface-2 flex items-center justify-center mt-2">
                  <span className="text-[10px] text-text-muted">{columnTasks.length}</span>
                </div>
              </div>
            );
          }

          return (
            <div
              key={col.key}
              className="flex flex-col w-72 shrink-0 rounded-lg bg-surface"
            >
              <div className="flex items-center justify-between px-3 py-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div
                    className="w-3 h-3 rounded-full shrink-0"
                    style={{ backgroundColor: col.color ?? "var(--color-text-muted)" }}
                  />
                  <h3 className="text-sm font-semibold text-text truncate">{col.label}</h3>
                  <span className="text-xs text-text-muted bg-surface-2 px-1.5 py-0.5 rounded-full shrink-0">
                    {columnTasks.length}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  {rights.mayCreateTask.allowed && (
                    <button
                      onClick={() => setAddingTaskColumn(col.key)}
                      className="p-1 rounded text-text-muted hover:text-text hover:bg-surface-2 transition-colors shrink-0"
                      aria-label={`Add a task to ${col.label}`}
                    >
                      <Plus size={14} />
                    </button>
                  )}
                  <button
                    onClick={() => toggleCollapse(col.key)}
                    className="p-1 rounded text-text-muted hover:text-text hover:bg-surface-2 transition-colors shrink-0"
                  >
                    <ChevronLeft size={14} />
                  </button>
                </div>
              </div>

              <SortableContext
                items={columnTasks.map((t) => t["id"] as string)}
                strategy={verticalListSortingStrategy}
              >
                <ColumnBody columnKey={col.key}>
                  {columnTasks.length === 0 && !isAdding && (
                    <div className="flex items-center justify-center h-20 text-xs text-text-muted">
                      No tasks
                    </div>
                  )}
                  {columnTasks.map((task) => (
                    <TaskCard key={task["id"] as string} task={task} onClick={onTaskClick} />
                  ))}
                  {isAdding && (
                    <AddTaskInlineGrouped
                      projectId={projectId}
                      columnKey={col.key}
                      groupBy={groupBy}
                      onAdd={handleAddTask}
                      onClose={() => setAddingTaskColumn(null)}
                    />
                  )}
                </ColumnBody>
              </SortableContext>
            </div>
          );
        })}

        <DragOverlay>
          {activeTask ? <TaskCardGhost task={activeTask} /> : null}
        </DragOverlay>
      </DndContext>
    </div>
  );
}

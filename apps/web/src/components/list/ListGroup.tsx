'use client';

import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { TaskRow, type CustomFieldDef } from './TaskRow';
import { ViewOnly, useRights } from "../access/ViewOnly";

type Member = {
  userId: string;
  user: { id: string; name: string | null; email: string };
};

type ListGroupProps = {
  groupKey: string;
  label: string;
  color: string | null;
  tasks: Record<string, unknown>[];
  customFields: CustomFieldDef[];
  visibleColumns: Set<string>;
  members: Member[];
  selectedIds: Set<string>;
  onSelect: (taskId: string) => void;
  onOpen: (taskId: string) => void;
  onToggleAll: (groupKey: string, taskIds: string[]) => void;
  expandedIds: Set<string>;
  onExpandToggle: (taskId: string) => void;
  onUpdateTask: (taskId: string, data: {
    title?: string;
    status?: string;
    priority?: string;
    assigneeId?: string | null;
    dueDate?: string | null;
  }) => void;
  onUpdateCustomField: (taskId: string, fieldId: string, value: unknown) => void;
  indent?: boolean;
  onSectionClick?: (sectionId: string) => void;
  /** Optional — when provided, render an "+ Add task" button in the header
   *  that calls back with the group key (sectionId / status / priority etc). */
  onAddTask?: (groupKey: string) => void;
};

export function ListGroup({
  groupKey,
  label,
  color,
  tasks,
  customFields,
  visibleColumns,
  members,
  selectedIds,
  onSelect,
  onOpen,
  onToggleAll,
  expandedIds,
  onExpandToggle,
  onUpdateTask,
  onUpdateCustomField,
  indent,
  onSectionClick,
  onAddTask,
}: ListGroupProps) {
  const rights = useRights();
  const [isCollapsed, setIsCollapsed] = useState(false);
  const groupColor = color ?? 'var(--color-text-muted)';

  const taskIds = tasks.map((t) => t['id'] as string);
  const allSelected = tasks.length > 0 && taskIds.every((id) => selectedIds.has(id));

  return (
    <div className={indent ? "ml-6 mb-1" : "mb-2"}>
      {/* Group header */}
      <div className={`flex items-center gap-2 py-1.5 border-b border-border ${indent ? "px-2 bg-surface/60" : "px-2 bg-surface sticky top-0 z-[5]"}`}>
        <button
          onClick={() => setIsCollapsed(!isCollapsed)}
          className="flex items-center gap-1 text-text-muted hover:text-text"
        >
          {isCollapsed ? (
            <ChevronRight className="h-4 w-4" />
          ) : (
            <ChevronDown className="h-4 w-4" />
          )}
        </button>

        {rights.mayChooseTasks && (
          <input
            type="checkbox"
            checked={allSelected}
            onChange={() => onToggleAll(groupKey, taskIds)}
            className="h-3.5 w-3.5 cursor-pointer rounded border-border accent-accent"
          />
        )}

        <span
          className="h-2.5 w-2.5 rounded-full shrink-0"
          style={{ backgroundColor: groupColor }}
        />

        <button
          type="button"
          onClick={() => onSectionClick?.(groupKey)}
          className="text-sm font-medium text-text hover:text-accent transition-colors"
        >
          {label}
        </button>
        <span className="text-xs text-text-muted">({tasks.length})</span>
        {onAddTask && (
          <button
            type="button"
            onClick={() => onAddTask(groupKey)}
            className="ml-auto text-xs text-text-muted hover:text-accent"
            title="Add task to this group"
          >
            + Add task
          </button>
        )}
      </div>

      {/* Tasks */}
      {!isCollapsed && (
        <div>
          {tasks.map((task) => {
            const taskId = task['id'] as string;
            return (
              <ViewOnly key={taskId} reason={rights.mayEditTask(task).reason}>
              <TaskRow
                task={task}
                customFields={customFields}
                visibleColumns={visibleColumns}
                members={members}
                depth={0}
                isSelected={selectedIds.has(taskId)}
                onSelect={() => onSelect(taskId)}
                onOpen={() => onOpen(taskId)}
                onExpandToggle={() => onExpandToggle(taskId)}
                isExpanded={expandedIds.has(taskId)}
                onUpdate={(data) => onUpdateTask(taskId, data)}
                onUpdateCustomField={(fieldId, value) =>
                  onUpdateCustomField(taskId, fieldId, value)
                }
              />
              </ViewOnly>
            );
          })}
          {tasks.length === 0 && (
            <div className="px-8 py-3 text-xs text-text-muted">No tasks</div>
          )}
        </div>
      )}
    </div>
  );
}

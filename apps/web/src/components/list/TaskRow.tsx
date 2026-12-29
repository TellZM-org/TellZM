'use client';

import { useState, useRef, useEffect } from 'react';
import {
  ChevronRight,
  ChevronDown,
  ChevronLeft,
  Circle,
  CheckCircle2,
  User,
  Calendar,
  GripVertical,
} from 'lucide-react';
import { PersonSees } from '../access/PersonSees';
import { FieldRenderer } from '../tasks/fields/FieldRenderer';
import { ChecklistQuickAction } from '../tasks/ChecklistQuickAction';
import { STATUS_COLUMNS, PRIORITY_COLUMNS } from '../../lib/group-by';
import { personName } from "../../lib/person-name";
import { useRights, useViewOnlyReason } from "../access/ViewOnly";

export type CustomFieldDef = {
  id: string;
  name: string;
  type: string;
  config: Record<string, unknown> | null;
};

type Member = {
  userId: string;
  user: { id: string; name: string | null; email: string };
};

type TagItem = { id: string; name: string; color: string };

/** API list tasks expose tags as `{ tag: { id, name, color } }[]`. */
export function normalizeTaskTags(raw: unknown): TagItem[] {
  if (!Array.isArray(raw)) return [];
  const out: TagItem[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    if (row["tag"] && typeof row["tag"] === "object") {
      const tag = row["tag"] as Record<string, unknown>;
      if (typeof tag["id"] === "string" && typeof tag["name"] === "string") {
        out.push({
          id: tag["id"],
          name: tag["name"],
          color: typeof tag["color"] === "string" ? tag["color"] : "#888884",
        });
      }
      continue;
    }
    if (typeof row["id"] === "string" && typeof row["name"] === "string") {
      out.push({
        id: row["id"],
        name: row["name"],
        color: typeof row["color"] === "string" ? row["color"] : "#888884",
      });
    }
  }
  return out;
}

type TaskRowProps = {
  task: Record<string, unknown>;
  customFields: CustomFieldDef[];
  visibleColumns: Set<string>;
  members: Member[];
  depth?: number;
  code?: string;
  isSelected: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onExpandToggle: () => void;
  isExpanded: boolean;
  onUpdate: (data: {
    title?: string;
    status?: string;
    priority?: string;
    assigneeId?: string | null;
    dueDate?: string | null;
  }) => void;
  onUpdateCustomField: (fieldId: string, value: unknown) => void;
  dragListeners?: unknown;
  onIndent?: () => void;
  onOutdent?: () => void;
  canIndent?: boolean;
  canOutdent?: boolean;
};

const PRIORITY_COLORS: Record<string, string> = Object.fromEntries(
  PRIORITY_COLUMNS.map((p) => [p.key, p.color ?? '#888884'])
);

const STATUS_COLORS: Record<string, string> = Object.fromEntries(
  STATUS_COLUMNS.map((s) => [s.key, s.color ?? '#888884'])
);

const STATUS_LABELS: Record<string, string> = Object.fromEntries(
  STATUS_COLUMNS.map((s) => [s.key, s.label])
);

type Popover = 'status' | 'priority' | 'assignee' | null;

function DropdownPortal({
  anchor,
  onClose,
  children,
}: {
  anchor: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  useEffect(() => {
    if (anchor.current) {
      const rect = anchor.current.getBoundingClientRect();
      setPos({ top: rect.bottom + 4, left: rect.left });
    }
  }, [anchor]);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (
        ref.current &&
        !ref.current.contains(e.target as Node) &&
        anchor.current &&
        !anchor.current.contains(e.target as Node)
      ) {
        onClose();
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [onClose, anchor]);

  if (!pos) return null;

  return (
    <div
      ref={ref}
      style={{ position: 'fixed', top: pos.top, left: pos.left, zIndex: 60 }}
      className="min-w-[160px] bg-surface border border-border rounded-lg shadow-xl py-1"
    >
      {children}
    </div>
  );
}

export function TaskRow({
  task,
  customFields,
  visibleColumns,
  members,
  depth = 0,
  code,
  isSelected,
  onSelect,
  onOpen,
  onExpandToggle,
  isExpanded,
  onUpdate,
  onUpdateCustomField,
  dragListeners,
  onIndent,
  onOutdent,
  canIndent = false,
  canOutdent = false,
}: TaskRowProps) {
  const title = (task['title'] as string) ?? '';
  const status = (task['status'] as string) ?? 'todo';
  const priority = (task['priority'] as string) ?? 'NONE';
  const assignee = task['assignee'] as { id: string; name: string | null; email: string } | null;
  const assigneeName = assignee && personName(assignee.name ? assignee : members?.find((m) => m.userId === assignee.id)?.user);
  const dueDate = (task['dueDate'] as string | null) ?? null;
  const tags = normalizeTaskTags(task['tags']);
  const taskId = task['id'] as string;
  const counts = task['_count'] as { subtasks?: number; checklistItems?: number } | undefined;
  const hasSubtasks = (counts?.subtasks ?? 0) > 0;
  const checklistTotal = counts?.checklistItems ?? 0;
  const inlineChecklist = task['checklistItems'] as
    | Array<{ id: string; title: string; isCompleted: boolean; isRecurring: boolean; sortOrder: number; mandatory?: boolean }>
    | undefined;
  const customValues =
    (task["customValues"] as { customFieldId: string; value: unknown }[] | undefined) ??
    (task["customFieldValues"] as { fieldId: string; value: unknown }[] | undefined)?.map((v) => ({
      customFieldId: v.fieldId,
      value: v.value,
    })) ??
    [];

  const isDone = status === 'done';
  const StatusIcon = isDone ? CheckCircle2 : Circle;

  // Choosing is no change: it follows the role, not the task.
  const mayChoose = useRights().mayChooseTasks;
  const refusal = useViewOnlyReason();
  const isViewOnly = refusal !== undefined;
  const [titleEditing, setTitleEditing] = useState(false);
  const [titleValue, setTitleValue] = useState(title);
  const [popover, setPopover] = useState<Popover>(null);
  const [editingCfId, setEditingCfId] = useState<string | null>(null);

  const statusRef = useRef<HTMLButtonElement>(null);
  const priorityRef = useRef<HTMLButtonElement>(null);
  const assigneeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    setTitleValue(title);
  }, [title]);

  const commitTitle = () => {
    setTitleEditing(false);
    const next = titleValue.trim();
    if (next && next !== title) {
      onUpdate({ title: next });
    } else {
      setTitleValue(title);
    }
  };

  const getCfValue = (fieldId: string) => {
    const found = customValues.find((v) => v.customFieldId === fieldId);
    return found?.value ?? null;
  };

  return (
    <div
      className={`group flex items-center border-b border-border hover:bg-surface-2 transition-colors ${
        isSelected ? 'bg-surface-2' : ''
      }`}
      style={dragListeners ? undefined : { paddingLeft: `${depth * 24 + 8}px` }}
      title={refusal}
    >
      {/* Drag handle (hierarchy mode only) */}
      {dragListeners ? (
        <button
          type="button"
          {...(dragListeners as React.HTMLAttributes<HTMLButtonElement>)}
          className="flex w-5 shrink-0 cursor-grab items-center justify-center text-text-muted opacity-0 group-hover:opacity-100 active:cursor-grabbing"
          onClick={(e) => e.stopPropagation()}
          aria-label="Drag to reorder"
        >
          <GripVertical className="h-3.5 w-3.5" />
        </button>
      ) : null}

      {/* Checkbox */}
      <div className="flex w-8 shrink-0 items-center justify-center">
        {mayChoose && (
          <input
            type="checkbox"
            checked={isSelected}
            onChange={onSelect}
            className="h-3.5 w-3.5 cursor-pointer rounded border-border accent-accent"
            onClick={(e) => e.stopPropagation()}
          />
        )}
      </div>

      {/* Expand arrow */}
      <div className="flex w-6 shrink-0 items-center justify-center">
        {hasSubtasks ? (
          <button
            onClick={onExpandToggle}
            className="rounded p-0.5 text-text-muted hover:text-text hover:bg-surface"
          >
            {isExpanded ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </button>
        ) : null}
      </div>

      {/* Status (always visible) */}
      <button
        ref={statusRef}
        type="button"
        disabled={isViewOnly}
        onClick={(e) => {
          e.stopPropagation();
          setPopover(popover === 'status' ? null : 'status');
        }}
        className="flex w-8 shrink-0 items-center justify-center"
        title={STATUS_LABELS[status] ?? status}
      >
        <StatusIcon
          className="h-4 w-4"
          style={{ color: STATUS_COLORS[status] ?? STATUS_COLORS['todo'] }}
        />
      </button>
      {popover === 'status' && (
        <DropdownPortal anchor={statusRef} onClose={() => setPopover(null)}>
          {STATUS_COLUMNS.map((s) => (
            <button
              key={s.key}
              type="button"
              onClick={() => {
                onUpdate({ status: s.key });
                setPopover(null);
              }}
              className="flex items-center gap-2 w-full px-3 py-1.5 text-xs text-text hover:bg-surface-2 transition-colors"
            >
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: s.color }} />
              {s.label}
            </button>
          ))}
        </DropdownPortal>
      )}

      {/* Code */}
      {code && (
        <div className="w-14 shrink-0 px-2 py-1.5 text-xs font-mono text-text-muted tabular-nums">
          {code}
        </div>
      )}

      {/* Title */}
      <div className="min-w-0 flex-1 px-2 py-1.5">
        {titleEditing ? (
          <input
            type="text"
            value={titleValue}
            onChange={(e) => setTitleValue(e.target.value)}
            onBlur={commitTitle}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitTitle();
              } else if (e.key === 'Escape') {
                setTitleValue(title);
                setTitleEditing(false);
              }
            }}
            autoFocus
            className="w-full bg-bg border border-accent rounded px-1.5 py-0.5 text-sm text-text outline-none"
          />
        ) : (
          <div
            onClick={onOpen}
            onDoubleClick={(e) => {
              e.stopPropagation();
              if (!isViewOnly) setTitleEditing(true);
            }}
            className={`text-sm cursor-pointer truncate ${
              isDone ? 'line-through text-text-muted' : 'text-text hover:underline'
            }`}
            title={refusal !== undefined ? `Click to open. ${refusal}` : "Click to open, double-click to rename"}
          >
            {title || <span className="text-text-muted italic">Untitled</span>}
          </div>
        )}
      </div>

      {/* Priority */}
      {visibleColumns.has('priority') && (
        <>
          <button
            ref={priorityRef}
            type="button"
            disabled={isViewOnly}
            onClick={(e) => {
              e.stopPropagation();
              setPopover(popover === 'priority' ? null : 'priority');
            }}
            className="flex w-16 shrink-0 items-center justify-center px-2 py-1.5"
            title={priority}
          >
            <span
              className="h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: PRIORITY_COLORS[priority] ?? PRIORITY_COLORS['NONE'] }}
            />
          </button>
          {popover === 'priority' && (
            <DropdownPortal anchor={priorityRef} onClose={() => setPopover(null)}>
              {PRIORITY_COLUMNS.map((p) => (
                <button
                  key={p.key}
                  type="button"
                  onClick={() => {
                    onUpdate({ priority: p.key });
                    setPopover(null);
                  }}
                  className="flex items-center gap-2 w-full px-3 py-1.5 text-xs text-text hover:bg-surface-2 transition-colors"
                >
                  <span className="h-2 w-2 rounded-full" style={{ backgroundColor: p.color }} />
                  {p.label}
                </button>
              ))}
            </DropdownPortal>
          )}
        </>
      )}

      {/* Assignee */}
      {visibleColumns.has('assignee') && (
        <>
          <button
            ref={assigneeRef}
            type="button"
            disabled={isViewOnly}
            onClick={(e) => {
              e.stopPropagation();
              setPopover(popover === 'assignee' ? null : 'assignee');
            }}
            className="flex w-24 shrink-0 items-center px-2 py-1.5 text-left"
          >
            {assigneeName ? (
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent text-[10px] font-medium text-white">
                  {assigneeName.charAt(0).toUpperCase()}
                </span>
                <span className="truncate text-xs text-text-muted">{assigneeName}</span>
              </div>
            ) : (
              <User className="h-4 w-4 text-text-muted opacity-40" />
            )}
          </button>
          {popover === 'assignee' && (
            <DropdownPortal anchor={assigneeRef} onClose={() => setPopover(null)}>
              <button
                type="button"
                onClick={() => {
                  onUpdate({ assigneeId: null });
                  setPopover(null);
                }}
                className="flex items-center gap-2 w-full px-3 py-1.5 text-xs text-text hover:bg-surface-2 transition-colors"
              >
                <User size={12} className="text-text-muted" />
                Unassigned
              </button>
              <div className="my-1 border-t border-border" />
              <PersonSees
                projectId={task['projectId'] as string | undefined}
                workspaceId={task['workspaceId'] as string | undefined}
                people={members.map((m) => ({ userId: m.userId, name: personName(m.user) }))}
                purpose="task"
                onChoose={(userId) => {
                  onUpdate({ assigneeId: userId });
                  setPopover(null);
                }}
              />
            </DropdownPortal>
          )}
        </>
      )}

      {/* Due date */}
      {visibleColumns.has('dueDate') && (
        <div className="flex w-28 shrink-0 items-center px-2 py-1.5">
          <input
            type="date"
            value={dueDate ? dueDate.substring(0, 10) : ''}
            onChange={(e) => onUpdate({ dueDate: e.target.value || null })}
            disabled={isViewOnly}
            onClick={(e) => e.stopPropagation()}
            className="w-full bg-transparent border-0 text-xs text-text-muted outline-none focus:text-text [color-scheme:dark] cursor-pointer"
          />
          {!dueDate && (
            <Calendar className="h-3 w-3 text-text-muted opacity-40 pointer-events-none -ml-5" />
          )}
        </div>
      )}

      {/* Tags */}
      {visibleColumns.has('tags') && (
        <div className="flex w-32 shrink-0 items-center gap-1 overflow-hidden px-2 py-1.5">
          {tags.length === 0 ? (
            <span className="text-xs text-text-muted opacity-40">—</span>
          ) : (
            tags.map((tag) => (
              <span
                key={tag.id}
                className="inline-flex shrink-0 items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium text-text"
                style={{
                  backgroundColor: `${tag.color}20`,
                  border: `1px solid ${tag.color}40`,
                }}
              >
                {tag.name}
              </span>
            ))
          )}
        </div>
      )}

      {/* Checklist quick-action */}
      {visibleColumns.has('checklist') && (
        <div
          className="flex w-20 shrink-0 items-center px-2 py-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          <ChecklistQuickAction
            taskId={taskId}
            totalHint={checklistTotal}
            inlineItems={inlineChecklist}
          />
        </div>
      )}

      {/* Custom fields */}
      {customFields.map((cf) => {
        if (!visibleColumns.has(`cf_${cf.id}`)) return null;
        const value = getCfValue(cf.id);
        const isEditing = editingCfId === cf.id;
        return (
          <div
            key={cf.id}
            className="flex w-32 shrink-0 items-center px-2 py-1.5"
            onClick={(e) => e.stopPropagation()}
          >
            <div
              className="w-full"
              onClick={() => !isEditing && !isViewOnly && setEditingCfId(cf.id)}
              onBlur={() => setEditingCfId(null)}
            >
              <FieldRenderer
                field={{
                  type: cf.type,
                  config: (cf.config as { options?: { key: string; label: string; color: string }[] } | null) ?? undefined,
                }}
                value={value}
                mode={isEditing ? 'edit' : 'display'}
                onChange={(v) => {
                  onUpdateCustomField(cf.id, v);
                }}
                members={members.map((m) => ({ userId: m.userId, name: m.user.name }))}
              />
            </div>
          </div>
        );
      })}

      {/* Indent / outdent (hierarchy mode only) */}
      {(onIndent || onOutdent) && (
        <div className="flex w-14 shrink-0 items-center justify-center gap-0.5 opacity-0 group-hover:opacity-100">
          {onOutdent && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (canOutdent) onOutdent();
              }}
              disabled={!canOutdent}
              className="rounded p-1 text-text-muted hover:bg-surface hover:text-text disabled:opacity-30 disabled:pointer-events-none"
              title="Outdent"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
            </button>
          )}
          {onIndent && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (canIndent) onIndent();
              }}
              disabled={!canIndent}
              className="rounded p-1 text-text-muted hover:bg-surface hover:text-text disabled:opacity-30 disabled:pointer-events-none"
              title="Indent"
            >
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

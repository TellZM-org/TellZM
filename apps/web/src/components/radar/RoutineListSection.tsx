"use client";

import { useState, useRef, useCallback } from "react";
import Link from "next/link";
import {
  Plus,
  ChevronDown,
  ChevronRight,
  Check,
  Inbox,
  ClipboardList,
} from "lucide-react";
import type { ListRadarItem, RoutineRadarStatus } from "@axon/shared-types";
import { formatDistanceToNow } from "date-fns";
import { Refused } from "../access/ViewOnly";
import { RecentRunsStrip } from "./RadarCellStates";
import { OwnerAvatar } from "./OwnerAvatar";
import { useCompanySlug } from "../../hooks/useCompanySlug";

type Props = {
  title: string;
  items: ListRadarItem[];
  workspaceSlug: string;
  onAddClick?: () => void;
  selectedIds?: Set<string>;
  onToggleSelection?: (id: string) => void;
  onSelectAll?: () => void;
  onRename?: (routineId: string, newName: string) => Promise<void>;
  /** Why the person may not change the routine of this owner, or undefined (spec 088). */
  refusalFor?: (ownerId: string | null) => string | undefined;
  showArchived?: boolean;
};

function StatusIndicator({ status }: { status: RoutineRadarStatus }) {
  switch (status) {
    case "completed":
      return (
        <span className="flex items-center justify-center w-4 h-4 rounded-full bg-success/20">
          <Check size={10} className="text-success" />
        </span>
      );
    case "on_track":
      return <span className="w-2.5 h-2.5 rounded-full bg-success" />;
    case "due_soon":
      return <span className="w-2.5 h-2.5 rounded-full bg-warning" />;
    case "overdue":
      return <span className="w-2.5 h-2.5 rounded-full bg-danger" />;
    default:
      return <span className="w-2.5 h-2.5 rounded-full bg-text-muted/40" />;
  }
}

function FrequencyBadge({ frequency }: { frequency: string }) {
  const lower = frequency.toLowerCase();
  if (lower !== "biweekly" && lower !== "yearly") return null;
  return (
    <span className="inline-flex items-center px-1.5 py-0.5 text-xs rounded bg-surface-2 text-text-muted">
      {lower}
    </span>
  );
}

/** Inline-editable routine name */
function InlineEditName({
  name,
  routineId,
  workspaceSlug,
  onRename,
  isArchived,
  hasProcessTemplate,
}: {
  name: string;
  routineId: string;
  workspaceSlug: string;
  onRename?: (routineId: string, newName: string) => Promise<void>;
  isArchived: boolean;
  hasProcessTemplate: boolean;
}) {
  const companySlug = useCompanySlug();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(name);
  const inputRef = useRef<HTMLInputElement>(null);

  const startEdit = useCallback(() => {
    if (!onRename) return;
    setValue(name);
    setEditing(true);
    setTimeout(() => inputRef.current?.select(), 0);
  }, [name, onRename]);

  const save = useCallback(async () => {
    const trimmed = value.trim();
    if (trimmed && trimmed !== name && onRename) {
      await onRename(routineId, trimmed);
    }
    setEditing(false);
  }, [value, name, routineId, onRename]);

  const cancel = useCallback(() => {
    setValue(name);
    setEditing(false);
  }, [name]);

  if (editing) {
    return (
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === "Enter") save();
          if (e.key === "Escape") cancel();
        }}
        autoFocus
        className="text-sm text-text bg-surface-2 border border-accent/40 rounded px-1 py-0.5 w-full focus:outline-none focus:ring-1 focus:ring-accent"
      />
    );
  }

  return (
    <span className="flex items-center gap-1 min-w-0">
      {hasProcessTemplate && (
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/routines/${routineId}`}
          title="Has process template"
          className="shrink-0 text-accent/70 hover:text-accent"
        >
          <ClipboardList size={13} />
        </Link>
      )}
      <Link
        href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/routines/${routineId}`}
        className={`text-sm truncate no-underline transition-colors ${
          isArchived ? "line-through text-text-muted" : "text-text hover:text-accent"
        }`}
        title={name}
        onDoubleClick={(e) => {
          if (onRename) { e.preventDefault(); startEdit(); }
        }}
      >
        {name}
      </Link>
    </span>
  );
}

export function RoutineListSection({
  title,
  items,
  workspaceSlug,
  onAddClick,
  selectedIds,
  onToggleSelection,
  onSelectAll,
  onRename,
  refusalFor,
  showArchived,
}: Props) {
  const companySlug = useCompanySlug();
  const [collapsed, setCollapsed] = useState(false);
  const hasSelection = !!selectedIds && !!onToggleSelection;

  const visibleItems = showArchived
    ? items
    : items.filter((item) => item.routine.isActive);
  const visibleIds = visibleItems.map((i) => i.routine.id);
  const allSelected =
    visibleIds.length > 0 &&
    visibleIds.every((id) => selectedIds?.has(id));

  return (
    <div>
      {/* Section header */}
      <button
        type="button"
        onClick={() => setCollapsed((v) => !v)}
        className="flex items-center justify-between w-full px-3 py-2 group"
      >
        <div className="flex items-center gap-2">
          {collapsed ? (
            <ChevronRight size={14} className="text-text-muted" />
          ) : (
            <ChevronDown size={14} className="text-text-muted" />
          )}
          <h3 className="text-sm font-medium text-text-muted uppercase tracking-wider">
            {title}
          </h3>
          <span className="text-xs text-text-muted/60">
            {visibleItems.length}
          </span>
          {hasSelection && visibleIds.length > 0 && (
            <label
              className="flex items-center gap-1 cursor-pointer ml-1"
              onClick={(e) => e.stopPropagation()}
            >
              <input
                type="checkbox"
                checked={allSelected}
                onChange={() => onSelectAll?.()}
                className="w-3 h-3 rounded border-border accent-accent"
              />
              <span className="text-[10px] text-text-muted">All</span>
            </label>
          )}
        </div>
        {onAddClick && (
          <span
            role="button"
            tabIndex={0}
            onClick={(e) => {
              e.stopPropagation();
              onAddClick();
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.stopPropagation();
                onAddClick();
              }
            }}
            className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-surface-2 transition-opacity"
          >
            <Plus size={14} className="text-text-muted" />
          </span>
        )}
      </button>

      {/* Content */}
      {!collapsed && (
        <>
          {visibleItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-center">
              <Inbox size={32} className="text-text-muted/30 mb-2" />
              <p className="text-xs text-text-muted mb-2">
                No {title.toLowerCase()}
              </p>
              {onAddClick && (
                <button
                  type="button"
                  onClick={onAddClick}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
                >
                  <Plus size={12} />
                  Add
                </button>
              )}
            </div>
          ) : (
            <div className="divide-y divide-border">
              {visibleItems.map((item, idx) => {
                const isArchived = !item.routine.isActive;
                const isSelected = selectedIds?.has(item.routine.id);

                return (
                  <div
                    key={item.routine.id}
                    className={`flex items-center gap-3 px-3 py-2 hover:bg-surface-2/50 transition-colors ${
                      isSelected ? "bg-accent/5" : ""
                    }`}
                  >
                    {/* Checkbox */}
                    {hasSelection && (
                      <Refused reason={refusalFor?.(item.routine.ownerId)}><input
                        type="checkbox"
                        aria-label={`Select ${item.routine.name}`}
                        disabled={refusalFor?.(item.routine.ownerId) !== undefined}
                        checked={!!isSelected}
                        onChange={() =>
                          onToggleSelection(item.routine.id)
                        }
                        className="w-3.5 h-3.5 rounded border-border accent-accent cursor-pointer shrink-0 disabled:cursor-default disabled:opacity-50"
                      /></Refused>
                    )}

                    {/* Row number */}
                    <span className="text-xs text-text-muted/50 w-5 text-right tabular-nums shrink-0">
                      {idx + 1}
                    </span>

                    {/* Status */}
                    <span className="shrink-0 flex items-center">
                      <StatusIndicator status={item.status} />
                    </span>

                    {/* Name + badges */}
                    <div className="flex items-center gap-1.5 min-w-0 flex-1">
                      <InlineEditName
                        name={item.routine.name}
                        routineId={item.routine.id}
                        workspaceSlug={workspaceSlug}
                        onRename={refusalFor?.(item.routine.ownerId) === undefined ? onRename : undefined}
                        isArchived={isArchived}
                        hasProcessTemplate={
                          !!item.routine.processTemplateId
                        }
                      />
                      <FrequencyBadge frequency={item.routine.frequency} />
                    </div>

                    {/* Source tags */}
                    <div className="hidden sm:flex items-center gap-1 shrink-0">
                      {item.routine.tags
                        .slice(0, 3)
                        .map(
                          (tag: {
                            id: string;
                            name: string;
                            color: string | null;
                          }) => (
                            <span
                              key={tag.id}
                              className="inline-flex items-center px-1.5 py-0.5 text-[10px] rounded-full font-medium"
                              style={{
                                backgroundColor: tag.color
                                  ? `${tag.color}20`
                                  : "var(--color-surface-2)",
                                color:
                                  tag.color ?? "var(--color-text-muted)",
                              }}
                            >
                              {tag.name}
                            </span>
                          ),
                        )}
                    </div>

                    {/* Last 6 runs — compact tracking strip (oldest → newest) */}
                    <span
                      className="hidden md:inline-flex shrink-0"
                      title="Last 6 scheduled runs"
                    >
                      <RecentRunsStrip cells={item.recentRuns ?? []} />
                    </span>

                    {/* Last run */}
                    <span className="hidden md:block text-xs text-text-muted shrink-0 w-20 text-right">
                      {item.lastRun
                        ? formatDistanceToNow(new Date(item.lastRun.date), {
                            addSuffix: true,
                          })
                        : "Never"}
                    </span>

                    {/* Owner */}
                    <span className="shrink-0">
                      <OwnerAvatar
                        name={item.routine.ownerName}
                        avatar={item.routine.ownerAvatar}
                      />
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

"use client";

import { useState, useRef, useCallback } from "react";
import Link from "next/link";
import { ClipboardList } from "lucide-react";
import type { DailyRadarItem, DailyCellState } from "@axon/shared-types";
import { Refused } from "../access/ViewOnly";
import { RadarCellStates } from "./RadarCellStates";
import { RadarTooltip } from "./RadarTooltip";
import { OwnerAvatar } from "./OwnerAvatar";
import { useCompanySlug } from "../../hooks/useCompanySlug";

const NOT_YOURS_TO_TICK = "Only people who take part in this routine can tick it off.";

type Props = {
  items: DailyRadarItem[];
  workspaceSlug: string;
  onToggle: (routineId: string, date: string, completed: boolean) => void;
  selectedIds?: Set<string>;
  onToggleSelection?: (id: string) => void;
  onRename?: (routineId: string, newName: string) => Promise<void>;
  /** Why the person may not change the routine of this owner, or undefined (spec 088). */
  refusalFor?: (ownerId: string | null) => string | undefined;
  /** Ticking a day off is also for the people who take part. */
  mayToggle?: (routine: DailyRadarItem["routine"]) => boolean;
  showArchived?: boolean;
};

const DAY_KEYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

function getTodayDayKey(): (typeof DAY_KEYS)[number] {
  return (DAY_KEYS[new Date().getDay()] ?? "sun") as (typeof DAY_KEYS)[number];
}

function getTodayDateString(): string {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function isPastOrToday(dayKey: string): boolean {
  const todayIdx = new Date().getDay();
  const dayIdx = DAY_KEYS.indexOf(dayKey as (typeof DAY_KEYS)[number]);
  return dayIdx >= 0 && dayIdx <= todayIdx;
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
        className="text-sm text-text bg-surface-2 border border-accent/40 rounded px-1 py-0.5 w-full max-w-[170px] focus:outline-none focus:ring-1 focus:ring-accent"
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
        className={`text-sm truncate max-w-[160px] no-underline transition-colors ${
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

export function DailyCalendarGrid({
  items,
  workspaceSlug,
  onToggle,
  selectedIds,
  onToggleSelection,
  onRename,
  refusalFor,
  mayToggle,
  showArchived,
}: Props) {
  const companySlug = useCompanySlug();
  const todayKey = getTodayDayKey();
  const todayDate = getTodayDateString();
  const hasSelection = !!selectedIds && !!onToggleSelection;

  return (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse min-w-[580px]">
        <thead>
          <tr>
            {hasSelection && (
              <th className="w-8 px-1 py-2" />
            )}
            <th className="text-left text-xs font-medium text-text-muted uppercase tracking-wider px-3 py-2 w-[200px]">
              Routine
            </th>
            {DAY_KEYS.map((key, i) => (
              <th
                key={key}
                className={`text-center text-xs font-medium uppercase tracking-wider px-1 py-2 w-12 ${
                  key === todayKey
                    ? "text-accent bg-accent/5 rounded-t-md"
                    : "text-text-muted"
                }`}
              >
                {DAY_LABELS[i]}
              </th>
            ))}
            <th className="w-8 px-2 py-2" />
          </tr>
        </thead>
        <tbody>
          {items.map((item) => {
            const isArchived = !item.routine.isActive;
            if (isArchived && !showArchived) return null;

            return (
              <tr
                key={item.routine.id}
                className={`border-t border-border hover:bg-surface-2/50 transition-colors ${
                  selectedIds?.has(item.routine.id)
                    ? "bg-accent/5"
                    : ""
                }`}
              >
                {hasSelection && (
                  <td className="px-2 py-2">
                    <Refused reason={refusalFor?.(item.routine.ownerId)}><input
                      type="checkbox"
                      aria-label={`Select ${item.routine.name}`}
                      disabled={refusalFor?.(item.routine.ownerId) !== undefined}
                      checked={selectedIds.has(item.routine.id)}
                      onChange={() => onToggleSelection(item.routine.id)}
                      className="w-3.5 h-3.5 rounded border-border accent-accent cursor-pointer disabled:cursor-default disabled:opacity-50"
                    /></Refused>
                  </td>
                )}
                <td className="px-3 py-2">
                  <InlineEditName
                    name={item.routine.name}
                    routineId={item.routine.id}
                    workspaceSlug={workspaceSlug}
                    onRename={refusalFor?.(item.routine.ownerId) === undefined ? onRename : undefined}
                    isArchived={isArchived}
                    hasProcessTemplate={!!item.routine.processTemplateId}
                  />
                </td>
                {DAY_KEYS.map((key) => {
                  const state: DailyCellState =
                    item.completions[key] ?? "not_scheduled";
                  const isToday = key === todayKey;
                  const isTickable =
                    isPastOrToday(key) &&
                    state !== "not_scheduled" &&
                    state !== "archived";
                  const canToggle = isTickable && mayToggle?.(item.routine) !== false;

                  return (
                    <td
                      key={key}
                      title={isTickable && !canToggle ? NOT_YOURS_TO_TICK : undefined}
                      className={`text-center px-1 py-2 ${
                        isToday ? "bg-accent/5" : ""
                      }`}
                    >
                      <RadarTooltip
                        data={{
                          name: item.routine.name,
                          frequency: item.routine.frequency,
                          ownerName: item.routine.ownerName,
                          lastRun: null,
                          nextDue: null,
                          status: state,
                        }}
                      >
                        <RadarCellStates
                          state={state}
                          isToday={isToday}
                          onClick={
                            canToggle
                              ? () =>
                                  onToggle(
                                    item.routine.id,
                                    todayDate,
                                    state !== "completed",
                                  )
                              : undefined
                          }
                        />
                      </RadarTooltip>
                    </td>
                  );
                })}
                <td className="px-2 py-2 text-center">
                  <OwnerAvatar
                    name={item.routine.ownerName}
                    avatar={item.routine.ownerAvatar}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

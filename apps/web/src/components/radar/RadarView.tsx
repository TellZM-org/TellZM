"use client";

import { useState, useMemo, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { Plus, Inbox, Archive, UserPlus, X, AlertTriangle, Calendar, Clock, Folder } from "lucide-react";
import { personName } from "../../lib/person-name";
import { useRadarData, useToggleCompletion } from "../../hooks/useRadar";
import { useMe, useWorkspaceMembers } from "../../hooks/useWorkspace";
import { useAllWork } from "../../hooks/useAllWork";
// Note: inline rename + bulk ops use api.patch directly (no per-routine hook needed)
import { DailyCalendarGrid } from "./DailyCalendarGrid";
import { RoutineListSection } from "./RoutineListSection";
import { QuarterlyBucketGrid } from "./QuarterlyBucketGrid";
import {
  RadarFilters,
  DEFAULT_FILTERS,
  DEFAULT_CADENCES,
  type RadarFilterState,
} from "./RadarFilters";
import type {
  DailyRadarItem,
  ListRadarItem,
  QuarterlyRadarItem,
  RadarRoutineInfo,
} from "@axon/shared-types";
import { taskPath } from "@axon/shared-types";
import { api, errorText } from "../../lib/api-client";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { useMyCapabilities, useReach } from "../../hooks/useCapabilities";
import { NoProjects } from "../access/NoProjects";

type Props = {
  workspaceId: string;
  workspaceSlug: string;
};

// All cadences shown in a single unified layout — no tab switching

function SkeletonGrid() {
  return (
    <div className="space-y-0">
      <div className="flex items-center gap-2 px-3 py-2">
        <div className="w-[200px] h-4 bg-surface-2 rounded animate-pulse" />
        {Array.from({ length: 7 }).map((_, i) => (
          <div
            key={i}
            className="w-9 h-4 bg-surface-2 rounded animate-pulse mx-1"
          />
        ))}
      </div>
      {Array.from({ length: 5 }).map((_, row) => (
        <div key={row} className="flex items-center gap-2 px-3 py-2 border-t border-border">
          <div className="w-[200px] h-4 bg-surface-2 rounded animate-pulse" />
          {Array.from({ length: 7 }).map((_, col) => (
            <div
              key={col}
              className="w-9 h-9 bg-surface-2 rounded-md animate-pulse mx-1"
            />
          ))}
        </div>
      ))}
    </div>
  );
}

function SkeletonList() {
  return (
    <div className="space-y-0 px-3 py-2">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="flex items-center gap-3 py-2">
          <div className="w-5 h-4 bg-surface-2 rounded animate-pulse" />
          <div className="w-2.5 h-2.5 bg-surface-2 rounded-full animate-pulse" />
          <div className="flex-1 h-4 bg-surface-2 rounded animate-pulse" />
          <div className="w-16 h-4 bg-surface-2 rounded animate-pulse" />
        </div>
      ))}
    </div>
  );
}

/** Check if a routine matches user/tag/search filters */
function matchesFilters(
  routine: RadarRoutineInfo,
  filters: RadarFilterState,
): boolean {
  if (filters.userIds.length > 0) {
    // Match if any selected user is the owner OR a participant — lets a
    // manager pick a teammate and see every routine that teammate is
    // involved in, not just ones they personally created.
    const ownerMatch = !!routine.ownerId && filters.userIds.includes(routine.ownerId);
    const participantMatch = (routine.participantIds ?? []).some((id) =>
      filters.userIds.includes(id),
    );
    if (!ownerMatch && !participantMatch) return false;
  }
  if (filters.tagIds.length > 0) {
    const routineTagIds = routine.tags.map((t) => t.id);
    if (!filters.tagIds.some((id) => routineTagIds.includes(id))) {
      return false;
    }
  }
  if (filters.search) {
    const q = filters.search.toLowerCase();
    if (!routine.name.toLowerCase().includes(q)) {
      return false;
    }
  }
  return true;
}

/** Bulk reassign modal */
function ReassignModal({
  count,
  members,
  onConfirm,
  onCancel,
}: {
  count: number;
  members: Array<{ id: string; name: string }>;
  onConfirm: (userId: string) => void;
  onCancel: () => void;
}) {
  const [selectedUser, setSelectedUser] = useState("");

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50">
      <div className="bg-surface border border-border rounded-lg shadow-xl p-5 w-96">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-sm font-medium text-text">
            Reassign {count} routine{count !== 1 ? "s" : ""}
          </h3>
          <button
            type="button"
            onClick={onCancel}
            className="text-text-muted hover:text-text"
          >
            <X size={16} />
          </button>
        </div>
        <select
          value={selectedUser}
          onChange={(e) => setSelectedUser(e.target.value)}
          className="w-full px-2.5 py-2 text-sm bg-surface-2 border border-border rounded-md text-text focus:outline-none focus:ring-1 focus:ring-accent mb-4"
        >
          <option value="">Select a user...</option>
          {members.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="px-3 py-1.5 text-sm text-text-muted hover:text-text transition-colors"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={() => selectedUser && onConfirm(selectedUser)}
            disabled={!selectedUser}
            className="px-3 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50"
          >
            Reassign
          </button>
        </div>
      </div>
    </div>
  );
}

const PRIORITY_DOT: Record<string, string> = {
  URGENT: "bg-priority-urgent",
  HIGH: "bg-priority-high",
  MEDIUM: "bg-priority-medium",
  LOW: "bg-priority-low",
  NONE: "bg-priority-none",
};

const STATUS_LABEL: Record<string, string> = {
  todo: "To Do",
  in_progress: "In Progress",
  in_review: "Review",
  done: "Done",
  completed: "Done",
};

function TaskRow({ task, workspaceSlug, dateLabel }: {
  task: {
    id: string; title: string; status: string; priority: string;
    assigneeName: string | null; assigneeAvatarUrl: string | null;
    projectName: string; projectSlug: string;
    tags: Array<{ id: string; name: string; color: string | null }>;
    dueDate: string | null;
  };
  workspaceSlug: string;
  dateLabel: React.ReactNode;
}) {
  const companySlug = useCompanySlug();
  return (
    <Link
      href={taskPath(workspaceSlug, task.id, companySlug)}
      className="flex items-center gap-2 px-3 py-1.5 hover:bg-surface-2/50 transition-colors no-underline group"
    >
      {/* Priority */}
      <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${PRIORITY_DOT[task.priority] ?? "bg-priority-none"}`} />

      {/* Title */}
      <span className="text-xs text-text truncate flex-1 group-hover:text-accent">{task.title}</span>

      {/* Tags (first 2) */}
      {task.tags.slice(0, 2).map((tag) => (
        <span
          key={tag.id}
          className="text-[9px] px-1 py-0 rounded border flex-shrink-0"
          style={{ borderColor: tag.color ?? "var(--color-border)", color: tag.color ?? "var(--color-text-muted)" }}
        >
          {tag.name}
        </span>
      ))}

      {/* Status */}
      <span className="text-[10px] text-text-muted/70 flex-shrink-0 hidden sm:inline">
        {STATUS_LABEL[task.status] ?? task.status}
      </span>

      {/* Assignee */}
      {task.assigneeName && (
        <span className="flex items-center gap-1 flex-shrink-0">
          {task.assigneeAvatarUrl ? (
            <img src={task.assigneeAvatarUrl} alt="" className="w-3.5 h-3.5 rounded-full" />
          ) : (
            <span className="w-3.5 h-3.5 rounded-full bg-surface-2 flex items-center justify-center text-[8px] text-text-muted">
              {task.assigneeName[0]?.toUpperCase()}
            </span>
          )}
        </span>
      )}

      {/* Date label */}
      {dateLabel}

      {/* Project */}
      <span className="text-[10px] text-text-muted/40 truncate max-w-[70px] flex-shrink-0 hidden md:inline">{task.projectName}</span>
    </Link>
  );
}

function weekLabel(daysFromNow: number): string {
  const start = new Date();
  start.setDate(start.getDate() + daysFromNow - start.getDay());
  const end = new Date(start);
  end.setDate(end.getDate() + 6);
  const fmt = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  return `${fmt(start)} – ${fmt(end)}`;
}

function UpcomingWeekPanel({ label, dateRange, tasks, workspaceSlug, color }: {
  label: string;
  dateRange: string;
  tasks: Array<{
    id: string; title: string; status: string; priority: string;
    assigneeName: string | null; assigneeAvatarUrl: string | null;
    projectName: string; projectSlug: string; dueDate: string | null;
    tags: Array<{ id: string; name: string; color: string | null }>;
  }>;
  workspaceSlug: string;
  color: string;
}) {
  return (
    <div className="bg-surface border border-border rounded-lg overflow-hidden">
      <div className="flex items-center justify-between px-3 py-2 border-b border-border">
        <div className="flex items-center gap-2">
          <Calendar size={12} className={color} />
          <h3 className="text-xs font-medium text-text-muted uppercase tracking-wider">{label}</h3>
          <span className="text-[10px] text-text-muted/50">{dateRange}</span>
          <span className="text-[11px] text-text-muted/60">{tasks.length}</span>
        </div>
      </div>
      {tasks.length === 0 ? (
        <div className="flex items-center justify-center h-16 text-xs text-text-muted">No tasks</div>
      ) : (
        <div className="divide-y divide-border/40 max-h-[200px] overflow-y-auto">
          {tasks.slice(0, 15).map((t) => {
            const d = t.dueDate ? new Date(t.dueDate) : null;
            const dayLabel = d ? d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }) : "";
            return (
              <TaskRow
                key={t.id}
                task={t}
                workspaceSlug={workspaceSlug}
                dateLabel={<span className="text-[10px] text-text-muted flex-shrink-0">{dayLabel}</span>}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

export function RadarView({ workspaceId, workspaceSlug }: Props) {
  const { hasOpenProjects, hasCapability, isSuccess: isRightsKnown } = useMyCapabilities(workspaceId);
  const refusalFor = useReach(workspaceId, "manage_routines", "routines");
  const { data: me } = useMe();
  // As the server decides it (toggleDailyCompletion): who takes part or holds the step ticks off, if the role includes it at all.
  const mayToggle = ({ ownerId, participantIds, stepHolderId }: RadarRoutineInfo) =>
    !isRightsKnown || me === undefined || (hasCapability("manage_routines") && (refusalFor(ownerId) === undefined || participantIds.includes(me.id) || stepHolderId === me.id));
  const mayAddRoutines = hasCapability("create_routines");
  const companySlug = useCompanySlug();
  const router = useRouter();
  const [filters, setFilters] = useState<RadarFilterState>({
    ...DEFAULT_FILTERS,
  });
  const { data, isLoading } = useRadarData(workspaceId);
  const toggleMutation = useToggleCompletion(workspaceId);
  const { data: members } = useWorkspaceMembers(workspaceId);

  // Bulk selection state
  const queryClient = useQueryClient();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [showReassignModal, setShowReassignModal] = useState(false);
  const [bulkLoading, setBulkLoading] = useState(false);
  const [bulkError, setBulkError] = useState<string | null>(null);

  const handleToggle = (routineId: string, date: string, completed: boolean) => {
    toggleMutation.mutate({ routineId, date, completed });
  };

  const handleAddRoutine = useCallback(
    (frequency: string) => {
      router.push(
        `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/routines?create=true&frequency=${frequency}`,
      );
    },
    [router, workspaceSlug],
  );

  // Inline rename handler
  const handleRename = useCallback(
    async (routineId: string, newName: string) => {
      await api.patch(`/routines/${routineId}`, { name: newName });
    },
    [],
  );

  // Selection helpers
  const toggleSelection = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const selectAll = useCallback((ids: string[]) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      const allSelected = ids.every((id) => next.has(id));
      if (allSelected) {
        ids.forEach((id) => next.delete(id));
      } else {
        ids.forEach((id) => next.add(id));
      }
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  // Bulk archive
  const handleBulkArchive = useCallback(async () => {
    setBulkLoading(true);
    setBulkError(null);
    try {
      await Promise.all(
        Array.from(selectedIds).map((id) =>
          api.patch(`/routines/${id}`, { isActive: false }),
        ),
      );
      clearSelection();
      window.location.reload();
    } catch (err) {
      setBulkError(errorText(err, "The routines could not be archived. Try again."));
    } finally {
      setBulkLoading(false);
    }
  }, [selectedIds, clearSelection]);

  // Bulk reassign
  const handleBulkReassign = useCallback(
    async (userId: string) => {
      setBulkLoading(true);
      setBulkError(null);
      const ids = Array.from(selectedIds);
      const answers = await Promise.allSettled(ids.map((id) => api.patch(`/routines/${id}`, { ownerId: userId })));
      // Those that were refused stay selected, with the reason.
      const refused = ids.filter((_, i) => answers[i]?.status === "rejected");
      const why = answers.find((one) => one.status === "rejected");
      setSelectedIds(new Set(refused));
      setShowReassignModal(false);
      setBulkLoading(false);
      if (why) {
        const reason = errorText(why.reason, "Try again.");
        setBulkError(refused.length === ids.length ? reason : `${refused.length} of ${ids.length} could not be reassigned. ${reason}`);
      }
      await queryClient.invalidateQueries({ queryKey: ["radar"] });
    },
    [selectedIds, queryClient],
  );

  // Filter data client-side
  const filteredData = useMemo(() => {
    if (!data) return null;

    const filterDaily = (items: DailyRadarItem[]): DailyRadarItem[] =>
      items.filter((item) => matchesFilters(item.routine, filters));

    const filterList = (items: ListRadarItem[]): ListRadarItem[] =>
      items.filter((item) => matchesFilters(item.routine, filters));

    const filterQuarterly = (
      items: QuarterlyRadarItem[],
    ): QuarterlyRadarItem[] =>
      items.filter((item) => matchesFilters(item.routine, filters));

    return {
      daily: filters.cadences.includes("daily")
        ? filterDaily(data.daily ?? [])
        : [],
      weekly: filters.cadences.includes("weekly")
        ? filterList(data.weekly ?? [])
        : [],
      monthly: filters.cadences.includes("monthly")
        ? filterList(data.monthly ?? [])
        : [],
      quarterly: filters.cadences.includes("quarterly")
        ? filterQuarterly(data.quarterly ?? [])
        : [],
      filters: data.filters,
    };
  }, [data, filters]);

  // Routine IDs per section for select-all: only those that this person may change
  const changeable = useCallback(
    (items: { routine: RadarRoutineInfo }[] | undefined) => (items ?? []).filter((i) => refusalFor(i.routine.ownerId) === undefined).map((i) => i.routine.id),
    [refusalFor],
  );
  const weeklyIds = useMemo(
    () => changeable(filteredData?.weekly),
    [filteredData?.weekly, changeable],
  );
  const monthlyIds = useMemo(
    () => changeable(filteredData?.monthly),
    [filteredData?.monthly, changeable],
  );
  const quarterlyIds = useMemo(
    () => changeable(filteredData?.quarterly),
    [filteredData?.quarterly, changeable],
  );

  const memberList = useMemo(
    () =>
      (members ?? []).map(
        (m: {
          userId: string;
          user: { name: string | null; email: string };
        }) => ({
          id: m.userId,
          name: personName(m.user),
        }),
      ),
    [members],
  );

  // ─── Tasks & Projects from All Work ─────────────────────
  const { data: allWorkTree } = useAllWork(workspaceId);

  type FlatTask = {
    id: string; title: string; status: string; priority: string; dueDate: string | null;
    assigneeId: string | null; assigneeName: string | null; assigneeAvatarUrl: string | null;
    projectId: string; projectName: string; projectSlug: string;
    customValues: Record<string, unknown>; updatedAt: string;
    tags: Array<{ id: string; name: string; color: string | null }>;
  };

  type FlatProject = { id: string; name: string; slug: string; color: string | null; totalTasks: number; completedTasks: number };

  const { overdueTasks, thisWeekTasks, week2Tasks, week3Tasks, week4Tasks, upcomingProjects } = useMemo(() => {
    if (!allWorkTree) return { overdueTasks: [], thisWeekTasks: [], week2Tasks: [], week3Tasks: [], week4Tasks: [], upcomingProjects: [] as FlatProject[] };

    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const dayOfWeek = today.getDay();
    const weekEnd = new Date(today); weekEnd.setDate(today.getDate() + (6 - dayOfWeek));
    const week2Start = new Date(weekEnd); week2Start.setDate(week2Start.getDate() + 1);
    const week2End = new Date(week2Start); week2End.setDate(week2End.getDate() + 6);
    const week3Start = new Date(week2End); week3Start.setDate(week3Start.getDate() + 1);
    const week3End = new Date(week3Start); week3End.setDate(week3End.getDate() + 6);
    const week4Start = new Date(week3End); week4Start.setDate(week4Start.getDate() + 1);
    const week4End = new Date(week4Start); week4End.setDate(week4End.getDate() + 6);

    const tasks: FlatTask[] = [];
    const seenTaskIds = new Set<string>();

    for (const proj of allWorkTree.projects) {
      const collectTask = (t: { id: string; title: string; status: string; priority: string; dueDate: string | null; assigneeId: string | null; assigneeName: string | null; assigneeAvatarUrl: string | null; projectId: string; projectName: string; customValues: Record<string, unknown>; updatedAt: string; tags?: Array<{ id: string; name: string; color: string | null }> }) => {
        if (seenTaskIds.has(t.id)) return;
        seenTaskIds.add(t.id);
        tasks.push({
          id: t.id, title: t.title, status: t.status, priority: t.priority, dueDate: t.dueDate,
          assigneeId: t.assigneeId, assigneeName: t.assigneeName, assigneeAvatarUrl: t.assigneeAvatarUrl,
          projectId: t.projectId, projectName: t.projectName ?? proj.name, projectSlug: proj.slug,
          customValues: t.customValues ?? {}, updatedAt: t.updatedAt, tags: t.tags ?? [],
        });
      };
      for (const t of proj.rootTasks ?? []) collectTask(t);
      for (const s of proj.sections ?? []) {
        for (const t of s.tasks ?? []) collectTask(t);
        for (const ss of s.subSections ?? []) {
          for (const t of ss.tasks ?? []) collectTask(t);
        }
      }
    }

    // Collect projects with tasks due in the 5–15 week window
    const week5Start = new Date(today); week5Start.setDate(today.getDate() + 35);
    const week15End = new Date(today); week15End.setDate(today.getDate() + 105);

    const projects: FlatProject[] = allWorkTree.projects
      .filter((p) => {
        const pct = p.totalTasks > 0 ? p.completedTasks / p.totalTasks : 0;
        if (pct >= 1 || p.slug === "") return false; // Without an address the project is closed.
        // Check if any task in this project has a due date in the 5–15 week range
        const projectTasks = tasks.filter((t) => t.projectId === p.id);
        return projectTasks.some((t) => {
          if (!t.dueDate) return false;
          const d = new Date(t.dueDate);
          return d >= week5Start && d <= week15End;
        });
      })
      .map((p) => ({ id: p.id, name: p.name, slug: p.slug, color: p.color, totalTasks: p.totalTasks, completedTasks: p.completedTasks }));

    const DONE = new Set(["done", "completed"]);
    const active = tasks.filter((t) => !DONE.has(t.status));
    const sortByDue = (a: FlatTask, b: FlatTask) => new Date(a.dueDate!).getTime() - new Date(b.dueDate!).getTime();

    const inRange = (t: FlatTask, start: Date, end: Date) => {
      if (!t.dueDate) return false;
      const d = new Date(t.dueDate);
      return d >= start && d <= end;
    };

    return {
      overdueTasks: active.filter((t) => t.dueDate && new Date(t.dueDate) < today).sort(sortByDue),
      thisWeekTasks: active.filter((t) => inRange(t, today, weekEnd)).sort(sortByDue),
      week2Tasks: active.filter((t) => inRange(t, week2Start, week2End)).sort(sortByDue),
      week3Tasks: active.filter((t) => inRange(t, week3Start, week3End)).sort(sortByDue),
      week4Tasks: active.filter((t) => inRange(t, week4Start, week4End)).sort(sortByDue),
      upcomingProjects: projects,
    };
  }, [allWorkTree]);

  // Shared props for list sections
  const bulkProps = {
    selectedIds,
    onToggleSelection: toggleSelection,
    onRename: handleRename,
    refusalFor,
    showArchived: filters.showArchived,
  };

  return (
    <div className="flex flex-col h-full">
      {/* Compact single-line filters */}
      <div className="px-4 lg:px-6 py-2 border-b border-border">
        <RadarFilters
          filters={filters}
          onFiltersChange={setFilters}
          availableFilters={
            data?.filters ?? {
              users: [],
              tags: [],
              cadences: DEFAULT_CADENCES,
            }
          }
          workspaceId={workspaceId}
        />
      </div>

      {/* Single scrollable layout — no tabs */}
      <div className="flex-1 overflow-y-auto p-4 lg:p-6 space-y-4">

        {/* Row 1: Daily — full width */}
        <div className="bg-surface border border-border rounded-lg overflow-hidden">
          <div className="flex items-center justify-between px-3 py-2">
            <div className="flex items-center gap-2">
              <h3 className="text-xs font-medium text-text-muted uppercase tracking-wider">Daily</h3>
              {filteredData?.daily && (
                <span className="text-[11px] text-text-muted/60">{filteredData.daily.length}</span>
              )}
            </div>
            {mayAddRoutines && (
              <button type="button" aria-label="Add a daily routine" onClick={() => handleAddRoutine("daily")} className="p-0.5 rounded hover:bg-surface-2 transition-colors">
                <Plus size={14} className="text-text-muted" aria-hidden />
              </button>
            )}
          </div>
          {isLoading ? (
            <SkeletonGrid />
          ) : !filteredData?.daily || filteredData.daily.length === 0 ? (
            <div className="flex items-center justify-center h-24 text-xs text-text-muted">
              No daily routines{filters.search ? " matching search" : ""}
            </div>
          ) : (
            <DailyCalendarGrid
              items={filteredData.daily}
              workspaceSlug={workspaceSlug}
              onToggle={handleToggle}
              mayToggle={mayToggle}
              {...bulkProps}
            />
          )}
        </div>

        {/* Row 2: Weekly + Monthly — side by side */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-surface border border-border rounded-lg overflow-hidden">
            {isLoading ? <SkeletonList /> : (
              <RoutineListSection
                title="Weekly"
                items={filteredData?.weekly ?? []}
                workspaceSlug={workspaceSlug}
                onAddClick={mayAddRoutines ? () => handleAddRoutine("weekly") : undefined}
                onSelectAll={() => selectAll(weeklyIds)}
                {...bulkProps}
              />
            )}
          </div>
          <div className="bg-surface border border-border rounded-lg overflow-hidden">
            {isLoading ? <SkeletonList /> : (
              <RoutineListSection
                title="Monthly"
                items={filteredData?.monthly ?? []}
                workspaceSlug={workspaceSlug}
                onAddClick={mayAddRoutines ? () => handleAddRoutine("monthly") : undefined}
                onSelectAll={() => selectAll(monthlyIds)}
                {...bulkProps}
              />
            )}
          </div>
        </div>

        {/* Row 3: Quarterly — full width */}
        {((filteredData?.quarterly ?? []).length > 0 || isLoading) && (
          <div className="bg-surface border border-border rounded-lg overflow-hidden">
            {isLoading ? <SkeletonList /> : (
              <QuarterlyBucketGrid
                items={filteredData?.quarterly ?? []}
                workspaceSlug={workspaceSlug}
                onAddClick={mayAddRoutines ? () => handleAddRoutine("quarterly") : undefined}
                onSelectAll={() => selectAll(quarterlyIds)}
                {...bulkProps}
              />
            )}
          </div>
        )}

        {/* Row 4: Overdue Tasks + This Week Tasks — side by side */}
        {hasOpenProjects === false && overdueTasks.length + thisWeekTasks.length === 0 ? (
          <NoProjects workspaceId={workspaceId} />
        ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Overdue Tasks */}
          <div className="bg-surface border border-border rounded-lg overflow-hidden">
            <div className="flex items-center gap-2 px-3 py-2 border-b border-border">
              <AlertTriangle size={13} className="text-danger" />
              <h3 className="text-xs font-medium text-danger uppercase tracking-wider">Overdue</h3>
              <span className="text-[11px] text-danger/60">{overdueTasks.length}</span>
            </div>
            {overdueTasks.length === 0 ? (
              <div className="flex items-center justify-center h-20 text-xs text-text-muted">No overdue tasks</div>
            ) : (
              <div className="divide-y divide-border/40 max-h-[280px] overflow-y-auto">
                {overdueTasks.slice(0, 20).map((t) => (
                  <TaskRow key={t.id} task={t} workspaceSlug={workspaceSlug} dateLabel={
                    <span className="text-[10px] text-danger font-medium flex-shrink-0">
                      {Math.ceil((Date.now() - new Date(t.dueDate!).getTime()) / 86400000)}d overdue
                    </span>
                  } />
                ))}
              </div>
            )}
          </div>

          {/* This Week Tasks */}
          <div className="bg-surface border border-border rounded-lg overflow-hidden">
            <div className="flex items-center gap-2 px-3 py-2 border-b border-border">
              <Clock size={13} className="text-info" />
              <h3 className="text-xs font-medium text-text-muted uppercase tracking-wider">This Week</h3>
              <span className="text-[11px] text-text-muted/60">{thisWeekTasks.length}</span>
            </div>
            {thisWeekTasks.length === 0 ? (
              <div className="flex items-center justify-center h-20 text-xs text-text-muted">No tasks due this week</div>
            ) : (
              <div className="divide-y divide-border/40 max-h-[280px] overflow-y-auto">
                {thisWeekTasks.slice(0, 20).map((t) => {
                  const d = new Date(t.dueDate!);
                  const isToday = d.toDateString() === new Date().toDateString();
                  const dayLabel = isToday ? "Today" : d.toLocaleDateString("en-US", { weekday: "short" });
                  return (
                    <TaskRow key={t.id} task={t} workspaceSlug={workspaceSlug} dateLabel={
                      <span className={`text-[10px] flex-shrink-0 ${isToday ? "text-warning font-medium" : "text-text-muted"}`}>
                        {dayLabel}
                      </span>
                    } />
                  );
                })}
              </div>
            )}
          </div>
        </div>
        )}

        {/* Row 5: Upcoming Work — 4 weeks in 2x2 grid */}
        {(week2Tasks.length > 0 || week3Tasks.length > 0 || week4Tasks.length > 0) && (
          <>
            <div className="flex items-center gap-2 pt-2">
              <Calendar size={14} className="text-accent" />
              <h2 className="text-xs font-semibold text-text-muted uppercase tracking-wider">Upcoming Work</h2>
            </div>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <UpcomingWeekPanel
                label="Week 2"
                dateRange={weekLabel(7)}
                tasks={week2Tasks}
                workspaceSlug={workspaceSlug}
                color="text-info"
              />
              <UpcomingWeekPanel
                label="Week 3"
                dateRange={weekLabel(14)}
                tasks={week3Tasks}
                workspaceSlug={workspaceSlug}
                color="text-accent"
              />
              <UpcomingWeekPanel
                label="Week 4"
                dateRange={weekLabel(21)}
                tasks={week4Tasks}
                workspaceSlug={workspaceSlug}
                color="text-warning"
              />

              {/* Next 5–15 Months Projects */}
              <div className="bg-surface border border-border rounded-lg overflow-hidden">
                <div className="flex items-center justify-between px-3 py-2 border-b border-border">
                  <div className="flex items-center gap-2">
                    <Folder size={12} className="text-success" />
                    <h3 className="text-xs font-medium text-text-muted uppercase tracking-wider">Projects</h3>
                    <span className="text-[10px] text-text-muted/50">next 5–15 weeks</span>
                    <span className="text-[11px] text-text-muted/60">{upcomingProjects.length}</span>
                  </div>
                </div>
                {upcomingProjects.length === 0 ? (
                  <div className="flex items-center justify-center h-16 text-xs text-text-muted">No active projects</div>
                ) : (
                  <div className="divide-y divide-border/40 max-h-[240px] overflow-y-auto">
                    {upcomingProjects.map((p) => {
                      const pct = p.totalTasks > 0 ? Math.round((p.completedTasks / p.totalTasks) * 100) : 0;
                      return (
                        <Link
                          key={p.id}
                          href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/projects/${p.slug}`}
                          className="flex items-center gap-2 px-3 py-1.5 hover:bg-surface-2/50 transition-colors no-underline group"
                        >
                          <div className="w-2 h-2 rounded-sm flex-shrink-0" style={{ backgroundColor: p.color ?? "var(--color-accent)" }} />
                          <span className="text-xs text-text truncate flex-1 group-hover:text-accent">{p.name}</span>
                          <div className="flex items-center gap-1.5 flex-shrink-0">
                            <div className="w-14 h-1.5 bg-surface-2 rounded-full overflow-hidden">
                              <div className="h-full bg-success rounded-full" style={{ width: `${pct}%` }} />
                            </div>
                            <span className="text-[10px] text-text-muted w-7 text-right">{pct}%</span>
                          </div>
                          <span className="text-[10px] text-text-muted/40 flex-shrink-0">{p.completedTasks}/{p.totalTasks}</span>
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Bulk action bar */}
      {selectedIds.size > 0 && (
        <div className="sticky bottom-0 z-40 flex items-center justify-between px-6 py-3 bg-surface border-t border-border shadow-lg">
          <div className="flex items-center gap-3">
            <span className="text-sm text-text">
              {selectedIds.size} selected
            </span>
            <button
              type="button"
              onClick={clearSelection}
              className="text-xs text-text-muted hover:text-text transition-colors"
            >
              Deselect all
            </button>
            {bulkError && <span role="alert" className="text-xs text-danger">{bulkError}</span>}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleBulkArchive}
              disabled={bulkLoading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-warning bg-warning/10 hover:bg-warning/20 border border-warning/30 rounded-md transition-colors disabled:opacity-50"
            >
              <Archive size={14} />
              Archive ({selectedIds.size})
            </button>
            <button
              type="button"
              onClick={() => setShowReassignModal(true)}
              disabled={bulkLoading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-accent bg-accent/10 hover:bg-accent/20 border border-accent/30 rounded-md transition-colors disabled:opacity-50"
            >
              <UserPlus size={14} />
              Reassign
            </button>
          </div>
        </div>
      )}

      {/* Reassign modal */}
      {showReassignModal && (
        <ReassignModal
          count={selectedIds.size}
          members={memberList}
          onConfirm={handleBulkReassign}
          onCancel={() => setShowReassignModal(false)}
        />
      )}
    </div>
  );
}

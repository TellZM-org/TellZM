"use client";

import { useState, useCallback, useMemo, useEffect } from "react";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  KeyboardSensor,
  TouchSensor,
  useSensors,
  useSensor,
  type DragStartEvent,
  type DragEndEvent,
  type DragOverEvent,
} from "@dnd-kit/core";
import { sortableKeyboardCoordinates, SortableContext, horizontalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useSectionReorder, useSectionReparent, computeSectionReorder } from "../../hooks/useSectionReorder";
import { kanbanCollisionDetection } from "../../lib/dnd/collisionDetection";
import { dropPlace } from "../../lib/dnd/dropPlace";
import { ProjectUnavailable } from "../access/ProjectUnavailable";
import { isClosedAnswer } from "../../lib/closed-answer";
import { KanbanColumn } from "./KanbanColumn";
import { TaskCardGhost } from "./TaskCardGhost";
import { GroupBySelector } from "./GroupBySelector";
import { GroupedBoard } from "./GroupedBoard";
import { BoardSetup, type BoardTemplate } from "./BoardSetup";
import { AddSectionInline } from "./AddSectionInline";
import { useSections, useCreateSection, useProjectViews, useUpdateViewConfig } from "../../hooks/useProjects";
import { useProjectTasks, useMoveTaskMutation } from "../../hooks/useTasks";
import { useBulkTasks } from "../../hooks/useBulkTasks";
import { anyAllowed } from "../../hooks/useWorkRights";
import { useCustomFields } from "../../hooks/useCustomFields";
import { useWorkspaces, useWorkspaceMembers } from "../../hooks/useWorkspace";
import { useQueryClient } from "@tanstack/react-query";
import { useTaskPanel } from "../../hooks/useTaskPanel";
import { Loader2, Plus, Settings2, CheckSquare, X, Trash2 } from "lucide-react";
import { Refused, useRights } from "../access/ViewOnly";

type TaskRecord = Record<string, unknown>;

// Sentinel id for the synthetic "No section" column. Tasks with a null
// sectionId (e.g. after their section was deleted) would otherwise render in no
// column at all and silently vanish from the board. Dropping onto this column
// maps back to `sectionId: null`.
const NO_SECTION_ID = "__none__";

type KanbanBoardProps = {
  projectId: string;
  workspaceSlug?: string;
};

const STORAGE_KEY_PREFIX = "board_groupBy";
const CARD_FIELDS_KEY_PREFIX = "board_card_fields";

function getStorageKey(projectId: string) {
  return `${STORAGE_KEY_PREFIX}_${projectId}`;
}

function getCardFieldsKey(projectId: string) {
  return `${CARD_FIELDS_KEY_PREFIX}_${projectId}`;
}

const PRIORITIES = ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"] as const;

export function KanbanBoard({ projectId, workspaceSlug }: KanbanBoardProps) {
  const { openTask } = useTaskPanel();
  const rights = useRights();
  const mayManageSections = rights.mayManageSections(projectId).allowed;
  // Who may not change the project keeps the way of grouping in this browser.
  const maySaveView = rights.mayEditProject(projectId).allowed;
  const [activeTask, setActiveTask] = useState<TaskRecord | null>(null);
  const [groupBy, setGroupBy] = useState(() => {
    if (typeof window === "undefined") return "section";
    try {
      const saved = localStorage.getItem(getStorageKey(projectId));
      return saved ?? "section";
    } catch {
      return "section";
    }
  });
  const [hideEmptyColumns, setHideEmptyColumns] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      const saved = localStorage.getItem(`${getStorageKey(projectId)}_hideEmpty`);
      return saved === "true";
    } catch {
      return false;
    }
  });
  const [showSetup, setShowSetup] = useState(false);
  const [isAddingSection, setIsAddingSection] = useState(false);

  // Card visibility config
  const [visibleFieldIds, setVisibleFieldIds] = useState<string[]>(() => {
    if (typeof window === "undefined") return [];
    try {
      const saved = localStorage.getItem(getCardFieldsKey(projectId));
      return saved ? (JSON.parse(saved) as string[]) : [];
    } catch {
      return [];
    }
  });
  const [showCardSettings, setShowCardSettings] = useState(false);

  // Bulk select mode
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkMoveOpen, setBulkMoveOpen] = useState(false);
  const [bulkPriorityOpen, setBulkPriorityOpen] = useState(false);

  const queryClient = useQueryClient();
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === workspaceSlug);
  const workspaceId = workspace?.id;

  const { data: sections, isLoading: sectionsLoading, error: sectionsError } = useSections(projectId);
  const { data: tasks, isLoading: tasksLoading, error: tasksError } = useProjectTasks(projectId);
  const { data: members } = useWorkspaceMembers(workspaceId);
  const { data: customFields } = useCustomFields(projectId);
  const { data: views } = useProjectViews(projectId);
  const updateViewConfig = useUpdateViewConfig(projectId);
  const createSection = useCreateSection(projectId);
  const moveTask = useMoveTaskMutation();
  const bulk = useBulkTasks();

  const boardView = useMemo(
    () => views?.find((v) => v.type === "BOARD"),
    [views],
  );

  // Only an answer of the server makes a board empty. A refused or failed request must not offer to set it up.
  const hasNoSections = sections?.length === 0;
  const hasNoTasks = tasks?.length === 0;

  useEffect(() => {
    if (hasNoSections && hasNoTasks) {
      setShowSetup(true);
    }
  }, [hasNoSections, hasNoTasks]);

  useEffect(() => {
    if (boardView?.config) {
      const saved = (boardView.config as Record<string, unknown>)["groupBy"] as string | undefined;
      if (saved) setGroupBy(saved);
      const hide = (boardView.config as Record<string, unknown>)["hideEmptyColumns"] as boolean | undefined;
      if (hide !== undefined) setHideEmptyColumns(hide);
    }
  }, [boardView]);

  const handleApplyTemplate = useCallback(
    async (template: BoardTemplate) => {
      for (const col of template.columns) {
        await createSection.mutateAsync({ name: col.name, color: col.color });
      }
      void queryClient.invalidateQueries({ queryKey: ["sections", projectId] });
      setShowSetup(false);
    },
    [createSection, queryClient, projectId],
  );

  const handleGroupByChange = useCallback(
    (field: string) => {
      setGroupBy(field);
      localStorage.setItem(getStorageKey(projectId), field);

      if (boardView && maySaveView) {
        const existing = (boardView.config ?? {}) as Record<string, unknown>;
        updateViewConfig.mutate({
          viewId: boardView.id,
          config: { ...existing, groupBy: field },
        });
      }
    },
    [projectId, boardView, updateViewConfig, maySaveView],
  );

  const handleHideEmptyToggle = useCallback(
    (hide: boolean) => {
      setHideEmptyColumns(hide);
      localStorage.setItem(`${getStorageKey(projectId)}_hideEmpty`, String(hide));

      if (boardView && maySaveView) {
        const existing = (boardView.config ?? {}) as Record<string, unknown>;
        updateViewConfig.mutate({
          viewId: boardView.id,
          config: { ...existing, hideEmptyColumns: hide },
        });
      }
    },
    [projectId, boardView, updateViewConfig, maySaveView],
  );

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 8 },
    }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
    useSensor(TouchSensor, {
      activationConstraint: { distance: 10 },
    }),
  );

  // Tasks whose primary sectionId is THIS column AND that aren't inside a
  // milestone (sub-section) — those render in the milestone sub-box instead.
  const getTasksForSection = useCallback(
    (sectionId: string) => {
      if (!tasks) return [];
      return tasks
        .filter((t) => t.sectionId === sectionId && !t.subSectionId)
        .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)) as TaskRecord[];
    },
    [tasks],
  );

  // Top-level sections only — milestones become nested boxes inside their
  // parent column rather than standalone columns. Sorted explicitly so column
  // order is stable even when several sections share a sortOrder (e.g. legacy
  // sections all created at 0 before the append-order fix).
  const topLevelSections = useMemo(() => {
    if (!sections) return [];
    return sections
      .filter((s) => !s.parentSectionId)
      .sort(
        (a, b) =>
          ((a.sortOrder ?? 0) as number) - ((b.sortOrder ?? 0) as number) ||
          (a.name ?? "").localeCompare(b.name ?? ""),
      );
  }, [sections]);

  // Tasks with no section (and not inside a milestone). Without a home column
  // these vanish from the board — surfaced in a synthetic "No section" column.
  const unsectionedTasks = useMemo(() => {
    if (!tasks) return [];
    return tasks
      .filter((t) => !t.sectionId && !t.subSectionId)
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)) as TaskRecord[];
  }, [tasks]);

  const milestonesByParent = useMemo(() => {
    const map = new Map<
      string,
      Array<{ id: string; name: string; color: string | null; parentSectionId: string | null }>
    >();
    if (!sections) return map;
    for (const s of sections) {
      if (!s.parentSectionId) continue;
      const list = map.get(s.parentSectionId) ?? [];
      list.push({
        id: s.id,
        name: s.name,
        color: s.color ?? null,
        parentSectionId: s.parentSectionId,
      });
      map.set(s.parentSectionId, list);
    }
    return map;
  }, [sections]);

  const getTasksForMilestone = useCallback(
    (milestoneId: string) => {
      if (!tasks) return [];
      return tasks
        .filter((t) => t.subSectionId === milestoneId)
        .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0)) as TaskRecord[];
    },
    [tasks],
  );

  const cardsIn = useCallback(
    (sectionId: string | null, milestoneId: string | null): string[] => {
      const shown = milestoneId ? getTasksForMilestone(milestoneId) : sectionId ? getTasksForSection(sectionId) : unsectionedTasks;
      return shown.map((task) => task.id as string);
    },
    [getTasksForMilestone, getTasksForSection, unsectionedTasks],
  );

  const handleDragStart = useCallback((event: DragStartEvent) => {
    const data = event.active.data.current as { type?: string; task?: TaskRecord } | undefined;
    if (data?.type === "TASK" && data.task) {
      setActiveTask(data.task);
    }
  }, []);

  const handleDragOver = useCallback(
    (_event: DragOverEvent) => {},
    [],
  );

  const sectionReorder = useSectionReorder(projectId);
  const sectionReparent = useSectionReparent(projectId);

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over } = event;
      setActiveTask(null);

      if (!over) return;

      const activeData = active.data.current as { type?: string; kind?: string; parentSectionId?: string | null } | undefined;
      const overData = over.data.current as { type?: string; kind?: string; parentSectionId?: string | null } | undefined;

      // Section/milestone reorder branch.
      if (activeData?.type === "section") {
        if (active.id === over.id) return;

        // Compute scopes to decide reorder-vs-reparent.
        const activeParent = activeData.parentSectionId ?? null;
        const overParentRaw =
          overData?.type === "section"
            ? (overData.parentSectionId ?? null)
            // Dropped on a TASK inside another column — use that column's
            // section id as the new parent.
            : overData?.type === "TASK" || overData?.type === "COLUMN"
              ? (overData as { sectionId?: string }).sectionId ?? null
              : null;
        // The synthetic "No section" column isn't a real parent — treat a drop
        // there as top-level (null).
        const overParent = overParentRaw === NO_SECTION_ID ? null : overParentRaw;

        if (activeParent === overParent) {
          // Same scope → just reorder within siblings.
          const next = computeSectionReorder(
            (sections ?? []) as Array<{ id: string; sortOrder?: number | null; parentSectionId?: string | null }>,
            active.id as string,
            over.id as string,
          );
          if (next) sectionReorder.mutate(next);
          return;
        }

        // Different scope → reparent. We treat the drop target as the new
        // parent (or null for top-level). Section being dragged onto a
        // milestone box currently isn't permitted — the milestone can't
        // host more milestones; only a top-level section can.
        const newParent =
          overData?.type === "section" && overData?.kind === "section"
            ? (over.id as string) // dropped on a top-level section → child
            : overData?.type === "section" && overData?.kind === "milestone"
              ? (overData.parentSectionId ?? null) // dropped on a milestone → same parent as it
              : overParent;
        sectionReparent.mutate({
          sectionId: active.id as string,
          parentSectionId: newParent,
        });
        return;
      }

      const taskId = active.id as string;
      if (over.id === taskId) return; // put down where it was
      const overDataTask = over.data.current as { type?: string; sectionId?: string; milestoneId?: string; task?: TaskRecord } | undefined;

      // Milestone drop → set subSectionId to milestone, keep parent sectionId.
      if (overDataTask?.type === "MILESTONE" && overDataTask.milestoneId) {
        const milestone = sections?.find((s) => s.id === overDataTask.milestoneId);
        const parentSectionId = milestone?.parentSectionId ?? null;
        if (parentSectionId) {
          moveTask.mutate({
            taskId,
            sectionId: parentSectionId,
            subSectionId: overDataTask.milestoneId,
            nextTo: dropPlace(event, cardsIn(parentSectionId, overDataTask.milestoneId)),
          });
        }
        return;
      }

      let targetSectionId: string | null = null;
      let targetSubSectionId: string | null = null;
      // Whether the drop resolved onto a known target. We move even when the
      // resolved section is null (the "No section" column), so a task can be
      // dragged OUT of a section — hence a flag rather than `if (targetSectionId)`.
      let resolvedDrop = false;
      if (overDataTask?.type === "COLUMN") {
        targetSectionId = overDataTask.sectionId ?? null;
        resolvedDrop = true;
      } else if (overDataTask?.type === "TASK") {
        // If the target task lives inside a milestone, the dragged task
        // joins that milestone — otherwise dropping on a task in a milestone
        // (which is the common case when the box has 2+ tasks) would move
        // the dragged task to the milestone's parent column instead.
        targetSectionId = (overDataTask.task?.["sectionId"] as string | null) ?? null;
        targetSubSectionId = (overDataTask.task?.["subSectionId"] as string | null) ?? null;
        resolvedDrop = true;
      } else if (overDataTask?.type === "section") {
        // The SortableKanbanColumn wrapper covers the whole column; dnd-kit
        // may match it before the inner COLUMN droppable. Treat dropping on
        // the wrapper as dropping on the column itself.
        targetSectionId = over.id as string;
        resolvedDrop = true;
      }

      // The synthetic "No section" column carries the sentinel id — a drop
      // there means "remove from any section".
      if (targetSectionId === NO_SECTION_ID) targetSectionId = null;

      if (resolvedDrop) {
        moveTask.mutate({
          taskId,
          sectionId: targetSectionId,
          // Drop on a column header (no targetSubSection) clears milestone.
          // Drop on a task in a milestone keeps that milestone.
          subSectionId: targetSubSectionId,
          nextTo: dropPlace(event, cardsIn(targetSectionId, targetSubSectionId)),
        });
      }
    },
    [cardsIn, moveTask, sectionReorder, sectionReparent, sections],
  );

  const handleAddSection = useCallback(
    (name: string, color?: string) => {
      createSection.mutate({ name, color });
      setIsAddingSection(false);
    },
    [createSection],
  );

  const toggleCardField = useCallback(
    (fieldId: string) => {
      setVisibleFieldIds((prev) => {
        const next = prev.includes(fieldId)
          ? prev.filter((id) => id !== fieldId)
          : [...prev, fieldId];
        try {
          localStorage.setItem(getCardFieldsKey(projectId), JSON.stringify(next));
        } catch {
          // ignore
        }
        return next;
      });
    },
    [projectId],
  );

  const toggleSelectMode = useCallback(() => {
    setSelectMode((prev) => {
      if (prev) setSelectedIds(new Set());
      return !prev;
    });
  }, []);

  const toggleSelectTask = useCallback((taskId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  }, []);

  const exitSelectMode = useCallback(() => {
    setSelectMode(false);
    setSelectedIds(new Set());
    setBulkMoveOpen(false);
    setBulkPriorityOpen(false);
  }, []);

  // The tasks that were left out stay chosen, so that the person sees which.
  const changeChosen = useCallback(
    async (action: "delete" | "move" | "set_priority", payload?: Record<string, unknown>) => {
      const leftOut = await bulk.run(action, Array.from(selectedIds), payload);
      if (leftOut.length > 0) setSelectedIds(new Set(leftOut));
      else exitSelectMode();
    },
    [bulk, selectedIds, exitSelectMode],
  );

  const handleBulkDelete = () => {
    if (!window.confirm(
      `Delete ${selectedIds.size} task(s)? They move to Trash, where you can restore them for 30 days.`,
    )) return;
    void changeChosen("delete");
  };

  const chosenTasks = (tasks ?? []).filter((task) => selectedIds.has(task.id));
  const mayEditChosen = anyAllowed(chosenTasks.map((task) => rights.mayEditTask(task)));
  const mayDeleteChosen = anyAllowed(chosenTasks.map((task) => rights.mayDeleteTask(task)));

  const isGrouped = groupBy !== "section";

  const sectionData = useMemo(
    () => (sections ?? []).map((s) => ({ id: s.id, name: s.name, color: s.color })),
    [sections],
  );

  const memberData = useMemo(
    () =>
      (members ?? []).map((m) => ({
        id: m.id,
        userId: m.userId,
        user: { id: m.user.id, name: m.user.name, email: m.user.email },
      })),
    [members],
  );

  const customFieldData = useMemo(
    () =>
      (customFields ?? []).map((cf) => ({
        id: cf.id,
        name: cf.name,
        type: cf.type,
        config: cf.config,
      })),
    [customFields],
  );

  const visibleCustomFields = useMemo(
    () =>
      customFieldData
        .filter((cf) => visibleFieldIds.includes(cf.id))
        .map((cf) => ({ id: cf.id, name: cf.name, type: cf.type })),
    [customFieldData, visibleFieldIds],
  );

  if (isClosedAnswer(sectionsError) || isClosedAnswer(tasksError)) return <ProjectUnavailable />;

  if (showSetup && hasNoSections && mayManageSections) {
    return <BoardSetup onApplyTemplate={handleApplyTemplate} />;
  }

  if (sectionsLoading || tasksLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-accent" />
      </div>
    );
  }

  if (!sections || !tasks) {
    return (
      <div role="alert" className="flex h-full items-center justify-center px-6 text-center">
        <p className="text-sm text-text-muted">The board could not be loaded. Try again in a moment.</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-3 px-4 py-2 border-b border-border shrink-0">
        <GroupBySelector
          currentGroupBy={groupBy}
          customFields={customFieldData}
          hideEmptyColumns={hideEmptyColumns}
          onChange={handleGroupByChange}
          onHideEmptyToggle={handleHideEmptyToggle}
        />

        {/* Card settings */}
        <div className="relative">
          <button
            onClick={() => setShowCardSettings((v) => !v)}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs text-text-muted hover:text-text bg-surface hover:bg-surface-2 border border-border rounded-md transition-colors"
          >
            <Settings2 size={14} />
            Card settings
          </button>
          {showCardSettings && (
            <>
              <div
                className="fixed inset-0 z-10"
                onClick={() => setShowCardSettings(false)}
              />
              <div className="absolute top-full left-0 mt-1 w-64 bg-surface-2 border border-border rounded-lg shadow-lg z-20 p-2">
                <div className="text-[11px] uppercase tracking-wide text-text-muted px-2 py-1">
                  Show on card
                </div>
                {customFieldData.length === 0 ? (
                  <div className="px-2 py-2 text-xs text-text-muted">
                    No custom fields defined.
                  </div>
                ) : (
                  <div className="max-h-64 overflow-y-auto">
                    {customFieldData.map((cf) => {
                      const checked = visibleFieldIds.includes(cf.id);
                      return (
                        <label
                          key={cf.id}
                          className="flex items-center gap-2 px-2 py-1.5 text-sm text-text hover:bg-surface rounded cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleCardField(cf.id)}
                            className="accent-accent"
                          />
                          <span className="flex-1">{cf.name}</span>
                          <span className="text-[10px] text-text-muted">{cf.type}</span>
                        </label>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          )}
        </div>

        {/* Bulk select toggle */}
        {rights.mayChooseTasks && (
          <button
            onClick={toggleSelectMode}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs border rounded-md transition-colors ${
              selectMode
                ? "bg-accent/20 text-accent border-accent"
                : "text-text-muted hover:text-text bg-surface hover:bg-surface-2 border-border"
            }`}
          >
            <CheckSquare size={14} />
            {selectMode ? `${selectedIds.size} selected` : "Select"}
          </button>
        )}
      </div>

      <div className="flex-1 min-h-0">
        {isGrouped ? (
          <GroupedBoard
            tasks={(tasks as TaskRecord[]) ?? []}
            groupBy={groupBy}
            sections={sectionData}
            members={memberData}
            customFields={customFieldData}
            hideEmptyColumns={hideEmptyColumns}
            viewId={projectId}
            projectId={projectId}
            defaultSectionId={sections?.[0]?.id ?? null}
            onTaskClick={openTask}
          />
        ) : (
          <div className="flex gap-4 p-4 h-full overflow-x-auto">
            <DndContext
              sensors={sensors}
              collisionDetection={kanbanCollisionDetection}
              onDragStart={handleDragStart}
              onDragOver={handleDragOver}
              onDragEnd={handleDragEnd}
            >
              <SortableContext
                items={topLevelSections.map((s) => s.id)}
                strategy={horizontalListSortingStrategy}
              >
              {topLevelSections.map((section) => (
                <SortableKanbanColumn key={section.id} sectionId={section.id} mayMove={mayManageSections}>
                  {(dragHandle) => (
                    <KanbanColumn
                      section={section}
                      tasks={getTasksForSection(section.id)}
                      milestones={milestonesByParent.get(section.id) ?? []}
                      getTasksForMilestone={getTasksForMilestone}
                      projectId={projectId}
                      onTaskClick={openTask}
                      visibleCustomFields={visibleCustomFields}
                      selectMode={selectMode}
                      selectedIds={selectedIds}
                      onToggleSelect={toggleSelectTask}
                      columnDragHandleProps={dragHandle}
                    />
                  )}
                </SortableKanbanColumn>
              ))}
              </SortableContext>

              {/* Synthetic "No section" column for tasks with a null sectionId
                  (e.g. after their section was deleted). Rendered outside the
                  SortableContext so it's a drop target but not reorderable, and
                  only when there's something to show. */}
              {unsectionedTasks.length > 0 && (
                <KanbanColumn
                  section={{ id: NO_SECTION_ID, name: "No section", color: null }}
                  tasks={unsectionedTasks}
                  projectId={projectId}
                  onTaskClick={openTask}
                  visibleCustomFields={visibleCustomFields}
                  selectMode={selectMode}
                  selectedIds={selectedIds}
                  onToggleSelect={toggleSelectTask}
                  hideAddButton
                />
              )}

              {(!sections || sections.length === 0) && !isAddingSection && (
                <div className="flex flex-col items-center justify-center w-72 shrink-0 py-8">
                  <p className="text-sm text-text-muted mb-3">No sections yet</p>
                  {mayManageSections && (
                    <button
                      onClick={() => setShowSetup(true)}
                      className="flex items-center gap-2 px-4 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors"
                    >
                      <Plus size={16} />
                      Set up board
                    </button>
                  )}
                </div>
              )}

              <DragOverlay>
                {activeTask ? <TaskCardGhost task={activeTask} /> : null}
              </DragOverlay>
            </DndContext>

            {mayManageSections && !showSetup && !isAddingSection && sections && sections.length > 0 && (
              <div className="flex items-start pt-2">
                <button
                  onClick={() => setIsAddingSection(true)}
                  className="flex items-center gap-2 px-3 py-2 text-sm text-text-muted bg-surface border border-dashed border-border rounded-lg hover:text-text hover:border-accent hover:bg-surface-2 transition-colors shrink-0"
                >
                  <Plus size={16} />
                  Add section
                </button>
              </div>
            )}

            {isAddingSection && (
              <div className="shrink-0">
                <AddSectionInline
                  onClose={() => setIsAddingSection(false)}
                  onAdd={handleAddSection}
                />
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bulk action bar */}
      {selectMode && (
        <div className="shrink-0 border-t border-border bg-surface-2 px-4 py-3 flex items-center gap-2">
          <span className="text-sm text-text mr-2">
            {selectedIds.size} task{selectedIds.size === 1 ? "" : "s"} selected
          </span>

          <Refused reason={mayDeleteChosen.reason}>
          <button
            onClick={handleBulkDelete}
            disabled={selectedIds.size === 0 || bulk.isRunning || !mayDeleteChosen.allowed}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-priority-urgent hover:bg-priority-urgent/10 border border-border rounded-md transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Trash2 size={14} />
            Delete
          </button>
          </Refused>

          {/* Move to section */}
          <div className="relative">
            <Refused reason={mayEditChosen.reason}>
            <button
              onClick={() => {
                setBulkMoveOpen((v) => !v);
                setBulkPriorityOpen(false);
              }}
              disabled={selectedIds.size === 0 || bulk.isRunning || !mayEditChosen.allowed}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-text hover:bg-surface border border-border rounded-md transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Move to section
            </button>
            </Refused>
            {bulkMoveOpen && (
              <>
                <div
                  className="fixed inset-0 z-10"
                  onClick={() => setBulkMoveOpen(false)}
                />
                <div className="absolute bottom-full left-0 mb-1 w-56 bg-surface-2 border border-border rounded-lg shadow-lg z-20 p-1 max-h-64 overflow-y-auto">
                  {(sections ?? []).length === 0 ? (
                    <div className="px-2 py-2 text-xs text-text-muted">No sections</div>
                  ) : (
                    sections?.map((s) => (
                      <button
                        key={s.id}
                        onClick={() => {
                          setBulkMoveOpen(false);
                          void changeChosen("move", { sectionId: s.id });
                        }}
                        className="flex items-center gap-2 w-full px-2 py-1.5 text-sm text-text hover:bg-surface rounded"
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: s.color ?? "var(--color-text-muted)" }}
                        />
                        <span className="truncate">{s.name}</span>
                      </button>
                    ))
                  )}
                </div>
              </>
            )}
          </div>

          {/* Change priority */}
          <div className="relative">
            <Refused reason={mayEditChosen.reason}>
            <button
              onClick={() => {
                setBulkPriorityOpen((v) => !v);
                setBulkMoveOpen(false);
              }}
              disabled={selectedIds.size === 0 || bulk.isRunning || !mayEditChosen.allowed}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-text hover:bg-surface border border-border rounded-md transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Change priority
            </button>
            </Refused>
            {bulkPriorityOpen && (
              <>
                <div
                  className="fixed inset-0 z-10"
                  onClick={() => setBulkPriorityOpen(false)}
                />
                <div className="absolute bottom-full left-0 mb-1 w-48 bg-surface-2 border border-border rounded-lg shadow-lg z-20 p-1">
                  {PRIORITIES.map((p) => (
                    <button
                      key={p}
                      onClick={() => {
                        setBulkPriorityOpen(false);
                        void changeChosen("set_priority", { priority: p });
                      }}
                      className="flex items-center gap-2 w-full px-2 py-1.5 text-sm text-text hover:bg-surface rounded"
                    >
                      <span
                        className={`w-2 h-2 rounded-full shrink-0 ${
                          p === "URGENT"
                            ? "bg-priority-urgent"
                            : p === "HIGH"
                            ? "bg-priority-high"
                            : p === "MEDIUM"
                            ? "bg-priority-medium"
                            : p === "LOW"
                            ? "bg-priority-low"
                            : "bg-priority-none"
                        }`}
                      />
                      {p}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>

          <div className="flex-1" />

          <button
            onClick={exitSelectMode}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-text-muted hover:text-text border border-border rounded-md transition-colors"
          >
            <X size={14} />
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}

function SortableKanbanColumn({
  sectionId,
  mayMove,
  children,
}: {
  sectionId: string;
  mayMove: boolean;
  children: (dragHandle: React.HTMLAttributes<HTMLButtonElement>) => React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: sectionId,
    disabled: { draggable: !mayMove, droppable: false },
    // kind + parentSectionId mirror the table/list view shape so a single
    // onDragEnd discriminator works across all three views. A kanban column
    // is always a top-level section (parentSectionId: null).
    data: { type: "section", kind: "section", parentSectionId: null },
  });
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
      }}
    >
      {children((listeners ?? {}) as React.HTMLAttributes<HTMLButtonElement>)}
    </div>
  );
}

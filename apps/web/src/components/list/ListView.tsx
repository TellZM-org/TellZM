'use client';

import { useState, useMemo, useCallback, useEffect } from 'react';
import { ArrowUp, ArrowDown, ChevronDown, ChevronRight, ChevronLeft, GripVertical, Plus, Loader2 } from 'lucide-react';
import { DndContext, closestCenter } from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy, useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ProjectUnavailable } from '../access/ProjectUnavailable';
import { isClosedAnswer } from '../../lib/closed-answer';
import { useTaskHierarchy } from '../tasks/useTaskHierarchy';
import { TaskRow, normalizeTaskTags } from './TaskRow';
import { ListGroup } from './ListGroup';
import { BulkActionBar } from './BulkActionBar';
import { ListFilters, emptyFilterState, type ListFilterState } from './ListFilters';
import { ColumnToggle, type ColumnDef } from './ColumnToggle';
import { GroupBySelector } from '../kanban/GroupBySelector';
import { useProjectTasks, useUpdateTask, useCreateTask } from '../../hooks/useTasks';
import { useTags } from '../../hooks/useWorkspaceLists';
import { useSectionReorder, computeSectionReorder } from '../../hooks/useSectionReorder';
import { useSections } from '../../hooks/useProjects';
import { useCustomFields, useUpdateFieldValue } from '../../hooks/useCustomFields';
import { useWorkspaceMembers } from '../../hooks/useWorkspace';
import { useTaskPanel } from '../../hooks/useTaskPanel';
import { api, errorText } from '../../lib/api-client';
import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useToast } from '../ui/Toast';
import { getGroupByConfig, groupTasksByField, NO_SECTION_GROUP_KEY } from '../../lib/group-by';
import { useViewOnly } from "../access/ViewOnly";

type SortConfig = {
  key: string;
  direction: 'asc' | 'desc';
};

function SortableHierarchyRow({
  id,
  depth,
  children,
}: {
  id: string;
  depth: number;
  children: (listeners: unknown) => React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id, disabled: useViewOnly(), data: { type: "task" } });
  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
        paddingLeft: depth * 24,
      }}
      {...attributes}
    >
      {children(listeners)}
    </div>
  );
}

function SortableSectionHeader({
  id,
  kind,
  parentSectionId,
  children,
}: {
  id: string;
  kind: "section" | "milestone";
  parentSectionId: string | null;
  children: (dragHandle: React.HTMLAttributes<HTMLButtonElement>) => React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id, disabled: useViewOnly(), data: { type: "section", kind, parentSectionId } });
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

type ListViewProps = {
  projectId: string;
  onSectionClick?: (sectionId: string) => void;
  /** Fires after the "+ Add section" button creates a new section. The
   *  parent uses this to immediately open the SectionDetailPanel for the
   *  fresh row so the user can rename / color / etc. */
  onSectionAdded?: (section: {
    id: string;
    name: string;
    color: string | null;
    isMilestone: boolean;
    parentSectionId: string | null;
  }) => void;
};

const BUILTIN_COLUMNS: ColumnDef[] = [
  { key: 'priority', label: 'Priority' },
  { key: 'assignee', label: 'Assignee' },
  { key: 'dueDate', label: 'Due Date' },
  { key: 'tags', label: 'Tags' },
  { key: 'checklist', label: 'Checklist' },
];

const GROUP_BY_STORAGE = (pid: string) => `list_groupBy_${pid}`;
const FILTERS_STORAGE = (pid: string) => `list_filters_${pid}`;
const COLUMNS_STORAGE = (pid: string) => `list_columns_${pid}`;

export function ListView({ projectId, onSectionClick, onSectionAdded }: ListViewProps) {
  const isViewOnly = useViewOnly();
  const [sort, setSort] = useState<SortConfig>({ key: 'sortOrder', direction: 'asc' });
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  const [prefsReady, setPrefsReady] = useState(false);
  const [groupBy, setGroupBy] = useState('section');
  const [filters, setFilters] = useState<ListFilterState>(emptyFilterState);
  const [visibleColumns, setVisibleColumns] = useState<Set<string>>(
    () => new Set(BUILTIN_COLUMNS.map((c) => c.key)),
  );

  useEffect(() => {
    setPrefsReady(false);
    try {
      const savedGroup = localStorage.getItem(GROUP_BY_STORAGE(projectId));
      if (savedGroup) setGroupBy(savedGroup);
      else setGroupBy('section');
      const savedFilters = localStorage.getItem(FILTERS_STORAGE(projectId));
      if (savedFilters) {
        setFilters({ ...emptyFilterState, ...(JSON.parse(savedFilters) as Partial<ListFilterState>) });
      } else {
        setFilters(emptyFilterState);
      }
      const savedCols = localStorage.getItem(COLUMNS_STORAGE(projectId));
      if (savedCols) setVisibleColumns(new Set(JSON.parse(savedCols) as string[]));
      else setVisibleColumns(new Set(BUILTIN_COLUMNS.map((c) => c.key)));
    } catch {
      setGroupBy('section');
      setFilters(emptyFilterState);
      setVisibleColumns(new Set(BUILTIN_COLUMNS.map((c) => c.key)));
    }
    setPrefsReady(true);
  }, [projectId]);

  const { openTask } = useTaskPanel();
  const { data: sections = [], error: sectionsError } = useSections(projectId);
  const needChecklists = visibleColumns.has('checklist');
  const { data: rawTasks = [], error: tasksError } = useProjectTasks(projectId, {
    includeSubtasks: true,
    includeChecklists: needChecklists,
  });
  const { data: customFields = [] } = useCustomFields(projectId);

  const workspaceId = rawTasks[0]?.workspaceId;
  const { data: members = [] } = useWorkspaceMembers(workspaceId);
  const { data: workspaceTags = [] } = useTags(workspaceId);

  const updateTask = useUpdateTask();
  const createTask = useCreateTask(projectId);
  const queryClient = useQueryClient();
  const updateFieldValueShared = useUpdateFieldValue('');

  const handleAddSection = useCallback(async () => {
    try {
      const created = await api.post<{
        id: string;
        name: string;
        color: string | null;
        isMilestone: boolean;
        parentSectionId: string | null;
      }>(`/projects/${projectId}/sections`, { name: "New section" });
      void queryClient.invalidateQueries({ queryKey: ["sections", projectId] });
      onSectionAdded?.(created);
    } catch {
      // ignore — toast handled by api client
    }
  }, [projectId, queryClient, onSectionAdded]);

  // Create a new task for the given group key, then open its detail panel.
  // groupBy=section → groupKey is the sectionId.
  // groupBy=status/priority → use as that field's value.
  // groupBy=assignee → groupKey is the assigneeId (or "unassigned").
  const handleAddTask = useCallback(
    (groupKey: string) => {
      const data: Parameters<typeof createTask.mutate>[0] = { title: "New task" };
      if (groupBy === "section" || groupBy === "subSection") {
        if (groupKey !== "__no_section__") data.sectionId = groupKey;
      } else if (groupBy === "status") {
        data.status = groupKey;
      } else if (groupBy === "priority") {
        data.priority = groupKey;
      }
      createTask.mutate(data, { onSuccess: (task) => openTask(task.id) });
    },
    [createTask, groupBy, openTask],
  );

  // Persist state
  useEffect(() => {
    if (prefsReady) localStorage.setItem(GROUP_BY_STORAGE(projectId), groupBy);
  }, [groupBy, prefsReady, projectId]);

  useEffect(() => {
    if (prefsReady) localStorage.setItem(FILTERS_STORAGE(projectId), JSON.stringify(filters));
  }, [filters, prefsReady, projectId]);

  useEffect(() => {
    if (prefsReady) localStorage.setItem(COLUMNS_STORAGE(projectId), JSON.stringify([...visibleColumns]));
  }, [visibleColumns, prefsReady, projectId]);

  // Build column defs including custom fields
  const allColumns = useMemo<ColumnDef[]>(
    () => [
      ...BUILTIN_COLUMNS,
      ...customFields.map((cf) => ({
        key: `cf_${cf.id}`,
        label: cf.name,
      })),
    ],
    [customFields]
  );

  // Apply filters
  const filteredTasks = useMemo(() => {
    return rawTasks.filter((t) => {
      if (filters.search) {
        const q = filters.search.toLowerCase();
        if (!t.title.toLowerCase().includes(q)) return false;
      }
      if (filters.statuses.length > 0 && !filters.statuses.includes(t.status)) {
        return false;
      }
      if (filters.priorities.length > 0 && !filters.priorities.includes(t.priority)) {
        return false;
      }
      if (filters.assignees.length > 0) {
        const key = t.assigneeId ?? '_unassigned';
        if (!filters.assignees.includes(key)) return false;
      }
      if (filters.tags.length > 0) {
        const tRec = t as unknown as { tags?: unknown };
        if (tRec.tags !== undefined) {
          const tagIds = normalizeTaskTags(tRec.tags).map((tag) => tag.id);
          if (!filters.tags.some((id) => tagIds.includes(id))) return false;
        }
      }
      return true;
    });
  }, [rawTasks, filters]);

  // Build grouping config
  const assigned = groupBy === 'assignee' ? filteredTasks : undefined;
  const config = useMemo(
    () =>
      getGroupByConfig(
        groupBy,
        sections.map((s) => ({ id: s.id, name: s.name, color: s.color })),
        members.map((m) => ({
          id: m.id,
          userId: m.userId,
          user: { id: m.user.id, name: m.user.name, email: m.user.email },
        })),
        customFields.map((cf) => ({
          id: cf.id,
          name: cf.name,
          type: cf.type,
          config: cf.config,
        })),
        assigned as unknown as Record<string, unknown>[] | undefined
      ),
    [groupBy, sections, members, customFields, assigned]
  );

  // Sort tasks
  const sortedTasks = useMemo(() => {
    const arr = [...filteredTasks];
    arr.sort((a, b) => {
      const aVal = (a as unknown as Record<string, unknown>)[sort.key];
      const bVal = (b as unknown as Record<string, unknown>)[sort.key];
      if (aVal === null || aVal === undefined) return 1;
      if (bVal === null || bVal === undefined) return -1;
      if (typeof aVal === 'string' && typeof bVal === 'string') {
        return sort.direction === 'asc' ? aVal.localeCompare(bVal) : bVal.localeCompare(aVal);
      }
      if (typeof aVal === 'number' && typeof bVal === 'number') {
        return sort.direction === 'asc' ? aVal - bVal : bVal - aVal;
      }
      return 0;
    });
    return arr;
  }, [filteredTasks, sort]);

  // Group tasks
  const groups = useMemo(() => {
    const taskRecords = sortedTasks as unknown as Record<string, unknown>[];
    return groupTasksByField(taskRecords, config);
  }, [sortedTasks, config]);

  // Hierarchy (only used when grouping by section)
  const hierarchyTasks = useMemo(
    () =>
      filteredTasks as unknown as Array<{
        id: string;
        parentTaskId?: string | null;
        sortOrder?: number;
      }>,
    [filteredTasks]
  );
  const hierarchy = useTaskHierarchy(projectId, hierarchyTasks);

  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => {
    if (typeof window === 'undefined') return new Set();
    try {
      const raw = window.localStorage.getItem(`list-collapsed:${projectId}`);
      if (raw) return new Set(JSON.parse(raw) as string[]);
    } catch {
      /* ignore */
    }
    return new Set();
  });
  const toggleCollapsed = useCallback(
    (taskId: string) => {
      setCollapsedIds((prev) => {
        const next = new Set(prev);
        if (next.has(taskId)) next.delete(taskId);
        else next.add(taskId);
        try {
          window.localStorage.setItem(
            `list-collapsed:${projectId}`,
            JSON.stringify([...next]),
          );
        } catch {
          /* ignore */
        }
        return next;
      });
    },
    [projectId]
  );

  const visibleTree = useMemo(
    () => hierarchy.tree.filter((n) => !n.ancestors.some((a) => collapsedIds.has(a))),
    [hierarchy.tree, collapsedIds]
  );
  const hierarchyTaskIds = useMemo(
    () => visibleTree.map((n) => n.task.id),
    [visibleTree]
  );

  const toggleSort = (key: string) => {
    setSort((prev) => {
      if (prev.key === key) {
        return { key, direction: prev.direction === 'asc' ? 'desc' : 'asc' };
      }
      return { key, direction: 'asc' };
    });
  };

  const handleSelect = useCallback((taskId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) {
        next.delete(taskId);
      } else {
        next.add(taskId);
      }
      return next;
    });
  }, []);

  const handleToggleAll = useCallback(
    (_groupKey: string, taskIds: string[]) => {
      const allSelected = taskIds.every((id) => selectedIds.has(id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (allSelected) {
          taskIds.forEach((id) => next.delete(id));
        } else {
          taskIds.forEach((id) => next.add(id));
        }
        return next;
      });
    },
    [selectedIds]
  );

  const handleExpandToggle = useCallback((taskId: string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) {
        next.delete(taskId);
      } else {
        next.add(taskId);
      }
      return next;
    });
  }, []);

  const handleUpdateTask = useCallback(
    (
      taskId: string,
      data: {
        title?: string;
        status?: string;
        priority?: string;
        assigneeId?: string | null;
        dueDate?: string | null;
      }
    ) => {
      updateTask.mutate({ taskId, data });
    },
    [updateTask]
  );

  const handleUpdateCustomField = useCallback(
    async (taskId: string, fieldId: string, value: unknown) => {
      try {
        await api.patch(`/custom-fields/${fieldId}/values`, {
          values: [{ taskId, value }],
        });
        void queryClient.invalidateQueries({ queryKey: ['tasks', projectId] });
      } catch (err) {
        console.error('Failed to update custom field', err);
      }
    },
    [queryClient, projectId]
  );

  // Silence unused var warning — we kept this hook import for reference
  void updateFieldValueShared;

  const { toast } = useToast();

  // Bulk actions
  const selectedArray = useMemo(() => [...selectedIds], [selectedIds]);

  const handleBulkSetStatus = useCallback(
    async (status: string) => {
      try {
        await api.post('/tasks/bulk', {
          action: 'set_status',
          taskIds: selectedArray,
          payload: { status },
        });
        void queryClient.invalidateQueries({ queryKey: ['tasks', projectId] });
        setSelectedIds(new Set());
      } catch (err) {
        console.error('Bulk status failed', err);
      }
    },
    [selectedArray, queryClient, projectId]
  );

  const handleBulkSetPriority = useCallback(
    async (priority: string) => {
      try {
        await api.post('/tasks/bulk', {
          action: 'set_priority',
          taskIds: selectedArray,
          payload: { priority },
        });
        void queryClient.invalidateQueries({ queryKey: ['tasks', projectId] });
        setSelectedIds(new Set());
      } catch (err) {
        console.error('Bulk priority failed', err);
      }
    },
    [selectedArray, queryClient, projectId]
  );

  const handleBulkAssign = useCallback(
    async (assigneeId: string | null) => {
      try {
        await api.post('/tasks/bulk', {
          action: 'assign',
          taskIds: selectedArray,
          payload: { assigneeId },
        });
        void queryClient.invalidateQueries({ queryKey: ['tasks', projectId] });
        setSelectedIds(new Set());
      } catch (err) {
        toast('error', errorText(err, 'The tasks could not be assigned.'));
      }
    },
    [selectedArray, queryClient, projectId, toast]
  );

  const router = useRouter();

  const handleBulkDelete = useCallback(async () => {
    if (selectedArray.length === 0) return;
    const n = selectedArray.length;
    const plural = n === 1 ? '' : 's';
    const restoreHint = n === 1 ? 'restore it' : 'restore them';
    if (!confirm(`Move ${n} task${plural} to Trash? You can ${restoreHint} within 30 days.`)) return;
    try {
      await api.post('/tasks/bulk', {
        action: 'delete',
        taskIds: selectedArray,
        payload: {},
      });
      void queryClient.invalidateQueries({ queryKey: ['tasks', projectId] });
      setSelectedIds(new Set());
      toast('success', `${n} task${plural} moved to Trash — restore within 30 days`, {
        label: 'View',
        onClick: () => router.push('/deleted-items'),
      });
    } catch (err) {
      console.error('Bulk delete failed', err);
      toast('error', 'The tasks could not be deleted.');
    }
  }, [selectedArray, queryClient, projectId, toast, router]);

  const memberData = useMemo(
    () =>
      members.map((m) => ({
        userId: m.userId,
        user: { id: m.user.id, name: m.user.name, email: m.user.email },
      })),
    [members]
  );

  const customFieldDefs = useMemo(
    () =>
      customFields.map((cf) => ({
        id: cf.id,
        name: cf.name,
        type: cf.type,
        config: cf.config,
      })),
    [customFields]
  );

  // Sortable header columns (only those currently visible + always-on title)
  const headerColumns = useMemo(() => {
    const cols: { key: string; label: string; width: string }[] = [
      { key: 'title', label: 'Task', width: 'flex-1 min-w-0' },
    ];
    if (visibleColumns.has('priority')) cols.push({ key: 'priority', label: 'Priority', width: 'w-16' });
    if (visibleColumns.has('assignee'))
      cols.push({ key: 'assigneeId', label: 'Assignee', width: 'w-24' });
    if (visibleColumns.has('dueDate')) cols.push({ key: 'dueDate', label: 'Due Date', width: 'w-28' });
    if (visibleColumns.has('tags')) cols.push({ key: 'tags', label: 'Tags', width: 'w-32' });
    if (visibleColumns.has('checklist')) cols.push({ key: 'checklist', label: 'Checklist', width: 'w-20' });
    customFieldDefs.forEach((cf) => {
      if (visibleColumns.has(`cf_${cf.id}`)) {
        cols.push({ key: `cf_${cf.id}`, label: cf.name, width: 'w-32' });
      }
    });
    return cols;
  }, [visibleColumns, customFieldDefs]);

  if (isClosedAnswer(sectionsError) || isClosedAnswer(tasksError)) return <ProjectUnavailable />;

  if (!prefsReady) {
    return (
      <div className="flex h-full items-center justify-center bg-bg">
        <Loader2 className="h-6 w-6 animate-spin text-accent" />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full bg-bg">
      {/* Toolbar */}
      <div className="flex items-center gap-2 px-4 py-2 border-b border-border shrink-0 flex-wrap">
        <GroupBySelector
          currentGroupBy={groupBy}
          customFields={customFieldDefs.map((cf) => ({ id: cf.id, name: cf.name, type: cf.type }))}
          hideEmptyColumns={false}
          onChange={setGroupBy}
          onHideEmptyToggle={() => {
            /* not applicable to list */
          }}
        />

        <div className="h-5 w-px bg-border" />

        <ListFilters
          filters={filters}
          onChange={setFilters}
          members={memberData}
          tags={workspaceTags.map((t) => ({
            id: t.id,
            name: t.name,
            color: (t as { color?: string | null }).color ?? '#888884',
          }))}
        />

        <div className="ml-auto flex items-center gap-2">
          {!isViewOnly && (
            <button
              type="button"
              onClick={() => void handleAddSection()}
              className="flex items-center gap-1 text-xs text-text-muted hover:text-accent px-2 py-1 rounded border border-dashed border-border hover:border-accent/40 transition-colors"
              title="Add a new section to this project"
            >
              <Plus className="h-3 w-3" /> Add section
            </button>
          )}
          <ColumnToggle
            columns={allColumns}
            visible={visibleColumns}
            onChange={setVisibleColumns}
          />
        </div>
      </div>

      {/* Column headers */}
      <div className="flex items-center border-b border-border bg-surface sticky top-0 z-10 px-2">
        <div className="w-8 shrink-0" />
        <div className="w-6 shrink-0" />
        <div className="w-8 shrink-0" />

        {headerColumns.map((col) => (
          <button
            key={col.key}
            onClick={() => toggleSort(col.key)}
            className={`flex items-center gap-1 px-2 py-2 text-xs font-medium text-text-muted hover:text-text ${col.width} ${
              col.key === 'title' ? '' : 'shrink-0 justify-center'
            }`}
          >
            {col.label}
            {sort.key === col.key &&
              (sort.direction === 'asc' ? (
                <ArrowUp className="h-3 w-3" />
              ) : (
                <ArrowDown className="h-3 w-3" />
              ))}
          </button>
        ))}
      </div>

      {/* Groups */}
      <div className="flex-1 overflow-y-auto">
        {groupBy === 'section' ? (
          <SectionGroupedList
            onAddTask={isViewOnly ? undefined : handleAddTask}
            projectId={projectId}
            sections={sections}
            config={config}
            groups={groups}
            customFieldDefs={customFieldDefs}
            visibleColumns={visibleColumns}
            memberData={memberData}
            selectedIds={selectedIds}
            handleSelect={handleSelect}
            openTask={openTask}
            handleToggleAll={handleToggleAll}
            expandedIds={expandedIds}
            handleExpandToggle={handleExpandToggle}
            handleUpdateTask={handleUpdateTask}
            handleUpdateCustomField={handleUpdateCustomField}
            onSectionClick={isViewOnly ? undefined : onSectionClick}
            hierarchy={hierarchy}
            collapsedTaskIds={collapsedIds}
            toggleTaskCollapsed={toggleCollapsed}
            visibleTree={visibleTree}
          />
        ) : (
          config.columns.map((col) => {
            const groupTasks = groups.get(col.key) ?? [];
            if (groupTasks.length === 0) return null;
            return (
              <ListGroup
                key={col.key}
                groupKey={col.key}
                label={col.label}
                color={col.color ?? null}
                tasks={groupTasks}
                customFields={customFieldDefs}
                visibleColumns={visibleColumns}
                members={memberData}
                selectedIds={selectedIds}
                onSelect={handleSelect}
                onOpen={openTask}
                onToggleAll={handleToggleAll}
                expandedIds={expandedIds}
                onExpandToggle={handleExpandToggle}
                onUpdateTask={handleUpdateTask}
                onUpdateCustomField={handleUpdateCustomField}
                onAddTask={isViewOnly ? undefined : handleAddTask}
              />
            );
          })
        )}

        {sortedTasks.length === 0 && (
          <div className="flex items-center justify-center py-16 text-sm text-text-muted">
            {filters.search ||
            filters.statuses.length > 0 ||
            filters.priorities.length > 0 ||
            filters.assignees.length > 0 ||
            filters.tags.length > 0
              ? 'No tasks match your filters'
              : 'No tasks yet'}
          </div>
        )}
      </div>

      {/* Bulk action bar */}
      {!isViewOnly && selectedIds.size > 0 && (
        <BulkActionBar
          selectedCount={selectedIds.size}
          members={memberData}
          projectId={projectId}
          workspaceId={workspaceId}
          onSetStatus={handleBulkSetStatus}
          onSetPriority={handleBulkSetPriority}
          onAssign={handleBulkAssign}
          onDelete={handleBulkDelete}
          onClear={() => setSelectedIds(new Set())}
        />
      )}
    </div>
  );
}

// Section-grouped list that nests sub-sections under parent sections
function SectionGroupedList({
  projectId,
  sections,
  config,
  groups,
  customFieldDefs,
  visibleColumns,
  memberData,
  selectedIds,
  handleSelect,
  openTask,
  handleToggleAll,
  expandedIds,
  handleExpandToggle,
  handleUpdateTask,
  handleUpdateCustomField,
  onSectionClick,
  onAddTask,
  hierarchy,
  collapsedTaskIds,
  toggleTaskCollapsed,
  visibleTree,
}: {
  projectId: string;
  sections: Array<{ id: string; name: string; color: string | null; parentSectionId?: string | null; sortOrder?: number }>;
  config: { columns: Array<{ key: string; label: string; color?: string }> };
  groups: Map<string, Record<string, unknown>[]>;
  customFieldDefs: Array<{ id: string; name: string; type: string; config: Record<string, unknown> | null }>;
  visibleColumns: Set<string>;
  memberData: Array<{ userId: string; user: { id: string; name: string | null; email: string } }>;
  selectedIds: Set<string>;
  handleSelect: (id: string) => void;
  openTask: (id: string) => void;
  handleToggleAll: (key: string, ids: string[]) => void;
  expandedIds: Set<string>;
  handleExpandToggle: (id: string) => void;
  handleUpdateTask: (id: string, data: Record<string, unknown>) => void;
  handleUpdateCustomField: (taskId: string, fieldId: string, value: unknown) => void;
  onSectionClick?: (sectionId: string) => void;
  onAddTask?: (groupKey: string) => void;
  hierarchy: ReturnType<typeof useTaskHierarchy>;
  collapsedTaskIds: Set<string>;
  toggleTaskCollapsed: (id: string) => void;
  visibleTree: Array<{ task: Record<string, unknown>; depth: number; code: string; hasChildren: boolean; ancestors: string[] }>;
}) {
  const isViewOnly = useViewOnly();
  const [collapsedSections, setCollapsedSections] = useState<Set<string>>(new Set());

  const toggleSection = (sectionId: string) => {
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(sectionId)) next.delete(sectionId);
      else next.add(sectionId);
      return next;
    });
  };

  const parentSections = config.columns.filter((col) => {
    // Shown only when a task stands outside every section, as on the board.
    if (col.key === NO_SECTION_GROUP_KEY) return (groups.get(col.key)?.length ?? 0) > 0;
    const sec = sections.find((s) => s.id === col.key);
    return !sec?.parentSectionId;
  });

  // Single top-level DndContext for the whole section-grouped list — handles
  // both section reorder and task drag (incl. cross-section drops). The
  // earlier nested DndContexts (one per section's tasks) broke everything.
  const sectionReorder = useSectionReorder(projectId);
  const allSortableIds = useMemo(() => {
    const ids: string[] = [];
    // Top-level sections in display order.
    for (const p of parentSections) ids.push(p.key);
    // Child milestones in display order, grouped by their parent.
    for (const p of parentSections) {
      for (const c of config.columns) {
        const sec = sections.find((s) => s.id === c.key);
        if (sec?.parentSectionId === p.key) ids.push(c.key);
      }
    }
    // Every visible task id.
    for (const node of visibleTree) ids.push(node.task['id'] as string);
    return ids;
  }, [parentSections, config.columns, sections, visibleTree]);

  const handleListDragEnd = (event: import('@dnd-kit/core').DragEndEvent) => {
    const { active, over } = event;
    if (!over) return;
    const activeType = (active.data.current as { type?: string } | undefined)?.type;
    const overType = (over.data.current as { type?: string } | undefined)?.type;

    // Section drag → global section reorder.
    if (activeType === "section") {
      if (overType !== "section") return;
      const next = computeSectionReorder(
        sections as Array<{ id: string; sortOrder?: number | null; parentSectionId?: string | null }>,
        active.id as string,
        over.id as string,
      );
      if (next) sectionReorder.mutate(next);
      return;
    }

    // Task dropped on a section/milestone header → cross-section move.
    if (activeType === "task" && overType === "section") {
      const overData = over.data.current as { kind?: "section" | "milestone"; parentSectionId?: string | null };
      const taskId = active.id as string;
      let sectionId: string | undefined;
      let subSectionId: string | null = null;
      if (overData.kind === "milestone") {
        sectionId = overData.parentSectionId ?? undefined;
        subSectionId = over.id as string;
      } else {
        sectionId = over.id as string;
      }
      if (sectionId) {
        handleUpdateTask(taskId, { sectionId, subSectionId });
      }
      return;
    }

    // Otherwise: task-onto-task → existing hierarchy reorder.
    hierarchy.handleDragEnd(event);
  };

  return (
    <DndContext sensors={hierarchy.sensors} collisionDetection={closestCenter} onDragEnd={handleListDragEnd}>
      <SortableContext items={allSortableIds} strategy={verticalListSortingStrategy}>
      {parentSections.map((parentCol) => {
        const isCollapsed = collapsedSections.has(parentCol.key);
        const directTasks = groups.get(parentCol.key) ?? [];
        const childSections = config.columns.filter((col) => {
          const sec = sections.find((s) => s.id === col.key);
          return sec?.parentSectionId === parentCol.key;
        });
        const childTaskCount = childSections.reduce((sum, c) => sum + (groups.get(c.key)?.length ?? 0), 0);
        const totalCount = directTasks.length + childTaskCount;

        return (
          <SortableSectionHeader key={parentCol.key} id={parentCol.key} kind="section" parentSectionId={null}>
            {(dragHandle) => (
          <div className="mb-1">
            {/* Parent section header */}
            <div className="flex items-center gap-2 px-2 py-1.5 bg-surface sticky top-0 z-[5] border-b border-border">
              {!isViewOnly && (
                <button
                  type="button"
                  {...dragHandle}
                  className="cursor-grab touch-none text-text-muted hover:text-text shrink-0 opacity-50 hover:opacity-100"
                  aria-label="Drag section to reorder"
                  title="Drag to reorder section"
                >
                  <GripVertical className="h-3.5 w-3.5" />
                </button>
              )}
              <button
                onClick={() => toggleSection(parentCol.key)}
                className="flex items-center gap-1 text-text-muted hover:text-text"
              >
                {isCollapsed ? (
                  <ChevronRight className="h-4 w-4" />
                ) : (
                  <ChevronDown className="h-4 w-4" />
                )}
              </button>
              <span
                className="h-2.5 w-2.5 rounded-full shrink-0"
                style={{ backgroundColor: parentCol.color ?? 'var(--color-text-muted)' }}
              />
              <button
                type="button"
                onClick={() => onSectionClick?.(parentCol.key)}
                className="text-sm font-medium text-text hover:text-accent transition-colors"
              >
                {parentCol.label}
              </button>
              <span className="text-xs text-text-muted">({totalCount})</span>
              {onAddTask && (
                <button
                  type="button"
                  onClick={() => onAddTask(parentCol.key)}
                  className="ml-auto text-xs text-text-muted hover:text-accent"
                  title="Add task to this section"
                >
                  + Add task
                </button>
              )}
            </div>

            {!isCollapsed && (
              <>
                {/* Direct tasks with hierarchy + DnD */}
                <SectionTasksWithHierarchy
                  sectionId={parentCol.key}
                  visibleTree={visibleTree}
                  hierarchy={hierarchy}
                  collapsedTaskIds={collapsedTaskIds}
                  toggleTaskCollapsed={toggleTaskCollapsed}
                  customFieldDefs={customFieldDefs}
                  visibleColumns={visibleColumns}
                  memberData={memberData}
                  selectedIds={selectedIds}
                  handleSelect={handleSelect}
                  openTask={openTask}
                  handleUpdateTask={handleUpdateTask}
                  handleUpdateCustomField={handleUpdateCustomField}
                />

                {/* Sub-sections (milestones) */}
                {childSections.map((childCol) => (
                  <SortableSectionHeader
                    key={childCol.key}
                    id={childCol.key}
                    kind="milestone"
                    parentSectionId={parentCol.key}
                  >
                    {(milestoneDragHandle) => (
                  <div className="ml-6 mb-1">
                    <div className="flex items-center gap-2 py-1.5 px-2 bg-surface/60 border-b border-border">
                      {!isViewOnly && (
                        <button
                          type="button"
                          {...milestoneDragHandle}
                          className="cursor-grab touch-none text-text-muted hover:text-text shrink-0 opacity-50 hover:opacity-100"
                          aria-label="Drag milestone to reorder"
                          title="Drag to reorder milestone"
                        >
                          <GripVertical className="h-3 w-3" />
                        </button>
                      )}
                      <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: childCol.color ?? parentCol.color ?? 'var(--color-text-muted)' }} />
                      <button type="button" onClick={() => onSectionClick?.(childCol.key)} className="text-sm font-medium text-text hover:text-accent transition-colors">
                        {childCol.label.replace(/^\s+/, '')}
                      </button>
                      <span className="text-xs text-text-muted">({(groups.get(childCol.key) ?? []).length})</span>
                      {onAddTask && (
                        <button
                          type="button"
                          onClick={() => onAddTask(childCol.key)}
                          className="ml-auto text-xs text-text-muted hover:text-accent"
                          title="Add task to this milestone"
                        >
                          + Add task
                        </button>
                      )}
                    </div>
                    <SectionTasksWithHierarchy
                      sectionId={childCol.key}
                      visibleTree={visibleTree}
                      hierarchy={hierarchy}
                      collapsedTaskIds={collapsedTaskIds}
                      toggleTaskCollapsed={toggleTaskCollapsed}
                      customFieldDefs={customFieldDefs}
                      visibleColumns={visibleColumns}
                      memberData={memberData}
                      selectedIds={selectedIds}
                      handleSelect={handleSelect}
                      openTask={openTask}
                      handleUpdateTask={handleUpdateTask}
                      handleUpdateCustomField={handleUpdateCustomField}
                    />
                  </div>
                    )}
                  </SortableSectionHeader>
                ))}

                {totalCount === 0 && (
                  <div className="px-8 py-3 text-xs text-text-muted">No tasks</div>
                )}
              </>
            )}
          </div>
            )}
          </SortableSectionHeader>
        );
      })}
      </SortableContext>
    </DndContext>
  );
}

function SortableSectionBlock({ id, children }: { id: string; children: (h: React.HTMLAttributes<HTMLButtonElement>) => React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
      }}
      className="mb-1"
    >
      {children((listeners ?? {}) as React.HTMLAttributes<HTMLButtonElement>)}
    </div>
  );
}

function SectionTasksWithHierarchy({
  sectionId,
  visibleTree,
  hierarchy,
  collapsedTaskIds,
  toggleTaskCollapsed,
  customFieldDefs,
  visibleColumns,
  memberData,
  selectedIds,
  handleSelect,
  openTask,
  handleUpdateTask,
  handleUpdateCustomField,
}: {
  sectionId: string;
  visibleTree: Array<{ task: Record<string, unknown>; depth: number; code: string; hasChildren: boolean; ancestors: string[] }>;
  hierarchy: ReturnType<typeof useTaskHierarchy>;
  collapsedTaskIds: Set<string>;
  toggleTaskCollapsed: (id: string) => void;
  customFieldDefs: Array<{ id: string; name: string; type: string; config: Record<string, unknown> | null }>;
  visibleColumns: Set<string>;
  memberData: Array<{ userId: string; user: { id: string; name: string | null; email: string } }>;
  selectedIds: Set<string>;
  handleSelect: (id: string) => void;
  openTask: (id: string) => void;
  handleUpdateTask: (id: string, data: Record<string, unknown>) => void;
  handleUpdateCustomField: (taskId: string, fieldId: string, value: unknown) => void;
}) {
  const isViewOnly = useViewOnly();
  const sectionNodes = useMemo(() => {
    const filtered = visibleTree.filter((node) => {
      const taskSectionId = (node.task['sectionId'] as string | null) ?? '';
      const taskSubSectionId = (node.task['subSectionId'] as string | null) ?? '';
      if (sectionId === NO_SECTION_GROUP_KEY) {
        return !taskSubSectionId && !taskSectionId;
      }
      return taskSubSectionId === sectionId || (!taskSubSectionId && taskSectionId === sectionId);
    });
    const filteredIds = new Set(filtered.map((n) => n.task['id'] as string));
    const codeMap = new Map<string, string>();
    const childCounters = new Map<string | null, number>();
    for (const node of filtered) {
      const taskId = node.task['id'] as string;
      const parentId = (node.task['parentTaskId'] as string | null) ?? null;
      const effectiveParent = parentId && filteredIds.has(parentId) ? parentId : null;
      const count = (childCounters.get(effectiveParent) ?? 0) + 1;
      childCounters.set(effectiveParent, count);
      const parentCode = effectiveParent ? codeMap.get(effectiveParent) : null;
      const code = parentCode ? `${parentCode}.${count}` : String(count);
      codeMap.set(taskId, code);
    }
    return filtered.map((node) => ({
      ...node,
      code: codeMap.get(node.task['id'] as string) ?? node.code,
    }));
  }, [visibleTree, sectionId]);

  if (sectionNodes.length === 0) return null;

  return (
    <>
      {sectionNodes.map((node) => {
          const taskId = node.task['id'] as string;
          const isCollapsed = collapsedTaskIds.has(taskId);
          return (
            <SortableHierarchyRow key={taskId} id={taskId} depth={node.depth}>
              {(listeners) => (
                <div className="flex items-center group">
                  {!isViewOnly && (
                    <div className="flex items-center gap-0.5 w-16 shrink-0 pl-1 text-text-muted">
                      <button
                        type="button"
                        {...(listeners as React.HTMLAttributes<HTMLButtonElement>)}
                        className="cursor-grab hover:text-text touch-none opacity-0 group-hover:opacity-100"
                      >
                        <GripVertical size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => hierarchy.handleOutdent(taskId)}
                        disabled={!hierarchy.canOutdent(taskId)}
                        className="opacity-0 group-hover:opacity-100 hover:text-text disabled:opacity-20 disabled:cursor-not-allowed"
                      >
                        <ChevronLeft size={10} />
                      </button>
                      <button
                        type="button"
                        onClick={() => hierarchy.handleIndent(taskId)}
                        disabled={!hierarchy.canIndent(taskId)}
                        className="opacity-0 group-hover:opacity-100 hover:text-text disabled:opacity-20 disabled:cursor-not-allowed"
                      >
                        <ChevronRight size={10} />
                      </button>
                    </div>
                  )}
                  <div className="flex-1 min-w-0">
                    <TaskRow
                      task={
                        node.hasChildren
                          ? {
                              ...node.task,
                              _count: {
                                ...(typeof node.task['_count'] === 'object' && node.task['_count'] !== null
                                  ? (node.task['_count'] as Record<string, number>)
                                  : {}),
                                subtasks: Math.max(
                                  (node.task['_count'] as { subtasks?: number } | undefined)?.subtasks ?? 0,
                                  1,
                                ),
                              },
                            }
                          : node.task
                      }
                      customFields={customFieldDefs}
                      visibleColumns={visibleColumns}
                      members={memberData}
                      depth={0}
                      code={node.code}
                      isSelected={selectedIds.has(taskId)}
                      onSelect={() => handleSelect(taskId)}
                      onOpen={() => openTask(taskId)}
                      onExpandToggle={() => toggleTaskCollapsed(taskId)}
                      isExpanded={!isCollapsed}
                      onUpdate={(data) => handleUpdateTask(taskId, data)}
                      onUpdateCustomField={(fieldId, value) =>
                        handleUpdateCustomField(taskId, fieldId, value)
                      }
                    />
                  </div>
                </div>
              )}
            </SortableHierarchyRow>
          );
        })}
    </>
  );
}

"use client";

import { Fragment, Suspense, useState, useCallback, useMemo, useEffect, useRef, use } from "react";
import { ArrowUpDown, Columns3, Download, Plus, X, GripVertical, ChevronLeft, ChevronRight, ChevronDown, FileSpreadsheet, Loader2, Eye, Pencil, ListChecks } from "lucide-react";
import { csvCell } from "@axon/shared-types";
import { DndContext, closestCenter } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { personName } from "../../../../../../src/lib/person-name";
import { useTaskHierarchy } from "../../../../../../src/components/tasks/useTaskHierarchy";
import { flattenProjectTree, type ProjectTreeNode } from "../../../../../../src/lib/project-tree";
import { useProjectTasks, useUpdateTask, useCreateTask } from "../../../../../../src/hooks/useTasks";
import { useSections } from "../../../../../../src/hooks/useProjects";
import { useSectionReorder, useSectionReparent, computeSectionReorder } from "../../../../../../src/hooks/useSectionReorder";
import { useCustomFields } from "../../../../../../src/hooks/useCustomFields";
import { useWorkspaceBySlug, useWorkspaceMembers } from "../../../../../../src/hooks/useWorkspace";
import { ViewOnly, useRights } from "../../../../../../src/components/access/ViewOnly";
import { useToast } from "../../../../../../src/components/ui/Toast";
import { TaskDetailPanel } from "../../../../../../src/components/tasks/TaskDetailPanel";
import { SectionDetailPanel } from "../../../../../../src/components/sections/SectionDetailPanel";
import FieldValueEditor from "../../../../../../src/components/custom-fields/FieldValueEditor";
import ColumnSettings from "../../../../../../src/components/views/ColumnSettings";
import { ChecklistQuickAction } from "../../../../../../src/components/tasks/ChecklistQuickAction";
import { ExportOptionsDialog, type ExportOptions } from "../../../../../../src/components/tasks/ExportOptionsDialog";
import { api, errorText } from "../../../../../../src/lib/api-client";
import { MemberPicker } from "../../../../../../src/components/ui/MemberPicker";
import {
  exportTasksToXlsx,
  type ExportCell,
} from "../../../../../../src/lib/export-tasks-xlsx";

type ChecklistItem = {
  id: string;
  title: string;
  isCompleted: boolean;
  isRecurring: boolean;
  sortOrder: number;
  mandatory?: boolean;
};

type Task = {
  id: string;
  title: string;
  status: string;
  priority: string;
  /** Undefined when the answer does not say it: then nobody knows whose the task is. */
  creatorId: string | undefined;
  assigneeId: string | null;
  dueDate: string | null;
  startDate: string | null;
  estimate: number | null;
  sectionId: string | null;
  subSectionId: string | null;
  parentTaskId: string | null;
  sortOrder: number;
  createdAt: string | null;
  updatedAt: string | null;
  assigneeName: string | null;
  tagLabels: string[];
  checklistTotal: number;
  checklistCompleted: number;
  checklistItems?: ChecklistItem[];
};

type CustomField = {
  id: string;
  name: string;
  type: string;
  config: Record<string, unknown> | null;
};

type Section = {
  id: string;
  name: string;
  color?: string | null;
  isMilestone?: boolean;
  sortOrder?: number;
  parentSectionId?: string | null;
};

type ColumnDef = {
  key: string;
  label: string;
  type: "builtin" | "custom";
  defaultVisible: boolean;
  width: number;
  fieldType?: string;
  cfConfig?: Record<string, unknown> | null;
};

type ColumnState = {
  key: string;
  visible: boolean;
  width?: number;
  label: string;
  type: "builtin" | "custom";
};

type SortConfig = { field: string; direction: "asc" | "desc" } | null;

const STATUS_OPTIONS = [
  { value: "todo", label: "Todo" },
  { value: "in_progress", label: "In Progress" },
  { value: "in_review", label: "In Review" },
  { value: "done", label: "Done" },
  { value: "cancelled", label: "Cancelled" },
  { value: "blocked", label: "Blocked" },
];

const PRIORITY_OPTIONS = [
  { value: "URGENT", label: "Urgent" },
  { value: "HIGH", label: "High" },
  { value: "MEDIUM", label: "Medium" },
  { value: "LOW", label: "Low" },
  { value: "NONE", label: "None" },
];

const BUILTIN_COLUMNS: ColumnDef[] = [
  { key: "title", label: "Title", type: "builtin", defaultVisible: true, width: 260 },
  { key: "status", label: "Status", type: "builtin", defaultVisible: true, width: 140 },
  { key: "priority", label: "Priority", type: "builtin", defaultVisible: true, width: 120 },
  { key: "assigneeId", label: "Assignee", type: "builtin", defaultVisible: true, width: 160 },
  { key: "sectionId", label: "Section", type: "builtin", defaultVisible: true, width: 140 },
  { key: "subSectionId", label: "Sub-section", type: "builtin", defaultVisible: true, width: 160 },
  { key: "dueDate", label: "Due Date", type: "builtin", defaultVisible: true, width: 140 },
  { key: "startDate", label: "Start Date", type: "builtin", defaultVisible: false, width: 140 },
  { key: "tags", label: "Tags", type: "builtin", defaultVisible: false, width: 160 },
  { key: "checklist", label: "Checklist", type: "builtin", defaultVisible: false, width: 110 },
  { key: "estimate", label: "Estimate", type: "builtin", defaultVisible: false, width: 110 },
  { key: "createdAt", label: "Created", type: "builtin", defaultVisible: false, width: 140 },
  { key: "updatedAt", label: "Updated", type: "builtin", defaultVisible: false, width: 140 },
];

function formatDate(value: string | null): string {
  if (!value) return "";
  try {
    return new Date(value).toLocaleDateString();
  } catch {
    return "";
  }
}

function toDateInputValue(value: string | null): string {
  if (!value) return "";
  try {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) return "";
    return d.toISOString().slice(0, 10);
  } catch {
    return "";
  }
}

const DEPTH_ROW_COLORS = [
  "rgba(124, 111, 247, 0.00)", // level 1 - no tint
  "rgba(124, 111, 247, 0.06)", // level 2 - purple
  "rgba(52, 211, 153, 0.06)",  // level 3 - green
  "rgba(251, 191, 36, 0.06)",  // level 4 - amber
  "rgba(96, 165, 250, 0.06)",  // level 5 - blue
  "rgba(248, 113, 113, 0.06)", // level 6+ - red
];

function SortableSectionRow({
  sectionId,
  kind,
  parentSectionId,
  bg,
  mayMove,
  children,
}: {
  sectionId: string;
  kind: "section" | "milestone";
  parentSectionId: string | null;
  bg: string;
  mayMove: boolean;
  children: (args: {
    dragHandleProps: React.HTMLAttributes<HTMLButtonElement>;
  }) => React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({
      id: sectionId,
      disabled: { draggable: !mayMove, droppable: false },
      // Tag the draggable so the parent DndContext can dispatch correctly
      // when this row is *active* (being dragged) OR *over* (a task is being
      // dropped onto this section row).
      data: { type: "section", kind, parentSectionId },
    });
  return (
    <tr
      ref={setNodeRef}
      {...attributes}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
        backgroundColor: bg,
      }}
      className="border-b border-[var(--color-border)]"
    >
      {children({
        dragHandleProps: (listeners ?? {}) as React.HTMLAttributes<HTMLButtonElement>,
      })}
    </tr>
  );
}

function SortableRow({
  taskId,
  mayMove,
  depth,
  children,
}: {
  taskId: string;
  mayMove: boolean;
  depth: number;
  children: (args: {
    dragHandleProps: React.HTMLAttributes<HTMLButtonElement>;
  }) => React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: taskId, disabled: { draggable: !mayMove, droppable: false }, data: { type: "task" } });
  const bg = DEPTH_ROW_COLORS[Math.min(depth, DEPTH_ROW_COLORS.length - 1)];
  return (
    <tr
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.4 : 1,
        backgroundColor: bg,
      }}
      {...attributes}
      className="border-b border-[var(--color-border)] hover:bg-[var(--color-surface-2)]/50 group"
    >
      {children({
        dragHandleProps: (listeners ?? {}) as React.HTMLAttributes<HTMLButtonElement>,
      })}
    </tr>
  );
}

export default function TableView(props: { params: Promise<{ workspaceSlug: string; projectId: string }> }) {
  const params = use(props.params);
  const rights = useRights();
  const mayManageSections = rights.mayManageSections(params.projectId).allowed;
  const { toast } = useToast();
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const openTask = useCallback((id: string) => setSelectedTaskId(id), []);
  const [editingSection, setEditingSection] = useState<{
    id: string; name: string; color: string | null; isMilestone: boolean; parentSectionId: string | null;
    description?: string | null; startDate?: string | null; dueDate?: string | null;
    assigneeId?: string | null; estimateMinutes?: number | null; teamId?: string | null;
  } | null>(null);
  // Inline expansion: when ON, every task row is followed by its checklist items
  // as sub-rows. Persisted in localStorage so the toggle survives reloads.
  const showChecklistsKey = `table_show_checklists_${params.projectId}`;
  const [showChecklistItems, setShowChecklistItems] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem(showChecklistsKey) === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem(showChecklistsKey, showChecklistItems ? "1" : "0");
    } catch {
      /* ignore */
    }
  }, [showChecklistItems, showChecklistsKey]);

  // Fetch checklists eagerly when the user toggled inline expansion ON. (The
  // popover lazy-fetches single tasks on click, so the column-only case stays
  // cheap.)
  const { data: rawTasks = [] } = useProjectTasks(params.projectId, {
    includeSubtasks: true,
    includeChecklists: showChecklistItems,
  });
  const { data: fetchedSections = [] } = useSections(params.projectId);
  const { data: customFields = [] } = useCustomFields(params.projectId) as {
    data: CustomField[] | undefined;
  };
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const { data: projectMeta } = useQuery<{ id: string; name: string }>({
    queryKey: ["project", params.projectId],
    queryFn: () => api.get<{ id: string; name: string }>(`/projects/${params.projectId}`),
    enabled: !!params.projectId,
  });
  const { data: members = [] } = useWorkspaceMembers(workspace?.id);
  const updateTask = useUpdateTask();
  const createTask = useCreateTask(params.projectId);
  const sectionReorder = useSectionReorder(params.projectId);
  const sectionReparent = useSectionReparent(params.projectId);

  const tasks: Task[] = useMemo(
    () =>
      rawTasks.map((t: Record<string, unknown>) => {
        const assignee = t["assignee"] as { name?: string | null; email?: string } | null;
        const tagsField = (t["tags"] as Array<{ tag?: { name?: string } }> | undefined) ?? [];
        const counts = t["_count"] as { subtasks?: number; checklistItems?: number } | undefined;
        const items = t["checklistItems"] as ChecklistItem[] | undefined;
        const progress = t["checklistProgress"] as { completed?: number; total?: number } | undefined;
        const checklistTotal = items?.length ?? progress?.total ?? counts?.checklistItems ?? 0;
        const checklistCompleted = items
          ? items.filter((i) => i.isCompleted).length
          : (progress?.completed ?? 0);
        return {
          id: t["id"] as string,
          title: (t["title"] as string) ?? "",
          status: (t["status"] as string) ?? "todo",
          priority: (t["priority"] as string) ?? "NONE",
          creatorId: t["creatorId"] as string | undefined,
          assigneeId: (t["assigneeId"] as string | null) ?? null,
          dueDate: (t["dueDate"] as string | null) ?? null,
          startDate: (t["startDate"] as string | null) ?? null,
          estimate: (t["estimate"] as number | null) ?? null,
          sectionId: (t["sectionId"] as string | null) ?? null,
          subSectionId: (t["subSectionId"] as string | null) ?? null,
          parentTaskId: (t["parentTaskId"] as string | null) ?? null,
          sortOrder: (t["sortOrder"] as number | null) ?? 0,
          createdAt: (t["createdAt"] as string | null) ?? null,
          updatedAt: (t["updatedAt"] as string | null) ?? null,
          assigneeName: assignee ? personName(assignee) : null,
          tagLabels: tagsField
            .map((tt) => tt?.tag?.name ?? "")
            .filter((x): x is string => x.length > 0),
          checklistTotal,
          checklistCompleted,
          checklistItems: items,
        };
      }),
    [rawTasks],
  );

  const sections: Section[] = useMemo(
    () =>
      fetchedSections.map((s: Record<string, unknown>) => ({
        id: s["id"] as string,
        name: s["name"] as string,
        color: (s["color"] as string | null) ?? null,
        isMilestone: (s["isMilestone"] as boolean | undefined) ?? false,
        sortOrder: (s["sortOrder"] as number | undefined) ?? 0,
        parentSectionId: (s["parentSectionId"] as string | null) ?? null,
      })),
    [fetchedSections],
  );

  // Build full column catalog (builtins + custom fields)
  const catalog: ColumnDef[] = useMemo(() => {
    const cfCols: ColumnDef[] = (customFields ?? []).map((f) => ({
      key: `cf_${f.id}`,
      label: f.name,
      type: "custom",
      defaultVisible: false,
      width: 160,
      fieldType: f.type,
      cfConfig: f.config,
    }));
    return [...BUILTIN_COLUMNS, ...cfCols];
  }, [customFields]);

  // Column state persisted in localStorage
  const visibilityKey = `table_columns_${params.projectId}`;
  const widthsKey = `table_column_widths_${params.projectId}`;

  const [columnState, setColumnState] = useState<ColumnState[]>([]);
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({});
  const [hydrated, setHydrated] = useState(false);

  // Hydrate from localStorage once on mount
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const w = window.localStorage.getItem(widthsKey);
      if (w) setColumnWidths(JSON.parse(w) as Record<string, number>);
    } catch {
      /* ignore */
    }
    setHydrated(true);
  }, [widthsKey]);

  // Sync column state with catalog (add new, preserve saved visibility)
  useEffect(() => {
    if (!hydrated) return;
    let savedVis: Record<string, boolean> = {};
    try {
      const raw = window.localStorage.getItem(visibilityKey);
      if (raw) savedVis = JSON.parse(raw) as Record<string, boolean>;
    } catch {
      /* ignore */
    }
    const next: ColumnState[] = catalog.map((c) => ({
      key: c.key,
      label: c.label,
      type: c.type,
      visible: savedVis[c.key] ?? c.defaultVisible,
      width: columnWidths[c.key] ?? c.width,
    }));
    setColumnState(next);
  }, [catalog, hydrated, visibilityKey, columnWidths]);

  const persistVisibility = useCallback(
    (next: ColumnState[]) => {
      if (typeof window === "undefined") return;
      const map: Record<string, boolean> = {};
      for (const c of next) map[c.key] = c.visible;
      try {
        window.localStorage.setItem(visibilityKey, JSON.stringify(map));
      } catch {
        /* ignore */
      }
    },
    [visibilityKey],
  );

  const persistWidths = useCallback(
    (next: Record<string, number>) => {
      if (typeof window === "undefined") return;
      try {
        window.localStorage.setItem(widthsKey, JSON.stringify(next));
      } catch {
        /* ignore */
      }
    },
    [widthsKey],
  );

  const visibleColumns = useMemo(
    () => columnState.filter((c) => c.visible),
    [columnState],
  );

  const catalogByKey = useMemo(() => {
    const m = new Map<string, ColumnDef>();
    for (const c of catalog) m.set(c.key, c);
    return m;
  }, [catalog]);

  const [sort, setSort] = useState<SortConfig>(null);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => {
    if (typeof window === "undefined") return new Set();
    try {
      const raw = window.localStorage.getItem(`table-collapsed:${params.projectId}`);
      if (raw) return new Set(JSON.parse(raw) as string[]);
    } catch {
      /* ignore */
    }
    return new Set();
  });
  const queryClient = useQueryClient();

  const addMilestone = useCallback(
    async (parentSectionId: string) => {
      try {
        // Create with a placeholder name, then open the full edit panel so the
        // user can set the real name + dates / assignee / colour in one place.
        const created = await api.post<{
          id: string;
          name: string;
          color: string | null;
          isMilestone: boolean;
          parentSectionId: string | null;
        }>(`/projects/${params.projectId}/sections`, {
          name: "New milestone",
          parentSectionId,
          isMilestone: true,
        });
        void queryClient.invalidateQueries({ queryKey: ["sections", params.projectId] });
        setEditingSection({
          id: created.id,
          name: created.name,
          color: created.color,
          isMilestone: created.isMilestone,
          parentSectionId: created.parentSectionId,
        });
      } catch (err) {
        toast("error", errorText(err, "The section could not be added."));
      }
    },
    [params.projectId, queryClient, toast],
  );

  const addSection = useCallback(
    async () => {
      try {
        const created = await api.post<{
          id: string;
          name: string;
          color: string | null;
          isMilestone: boolean;
          parentSectionId: string | null;
        }>(`/projects/${params.projectId}/sections`, {
          name: "New section",
        });
        void queryClient.invalidateQueries({ queryKey: ["sections", params.projectId] });
        setEditingSection({
          id: created.id,
          name: created.name,
          color: created.color,
          isMilestone: created.isMilestone,
          parentSectionId: created.parentSectionId,
        });
      } catch (err) {
        toast("error", errorText(err, "The section could not be added."));
      }
    },
    [params.projectId, queryClient, toast],
  );

  const tellNotAdded = (err: unknown) => toast("error", errorText(err, "The task could not be added."));

  // Positional inserter (used by hover affordances between rows).
  // Computes a fractional sortOrder so the new task lands between `prev` and
  // `next`, in `prev`'s section (or just under it for section headers).
  const insertTaskAt = (
    prev: ProjectTreeNode & { task: Task | null },
    next: (ProjectTreeNode & { task: Task | null }) | undefined,
  ) => {
    let sectionId: string | undefined;
    let sortOrder: number | undefined;

    if (prev.kind === "task" && prev.task) {
      sectionId = prev.task.subSectionId ?? prev.task.sectionId ?? undefined;
      const prevSort = prev.task.sortOrder ?? 0;
      if (
        next?.kind === "task" &&
        next.task &&
        (next.task.subSectionId ?? next.task.sectionId ?? null) ===
          (prev.task.subSectionId ?? prev.task.sectionId ?? null)
      ) {
        const nextSort = next.task.sortOrder ?? prevSort + 2000;
        sortOrder = (prevSort + nextSort) / 2;
      } else {
        sortOrder = prevSort + 1000;
      }
    } else {
      // Section/milestone header — insert at top of its section. The id of the row has a prefix, its data has not.
      const header = prev.data as { id: string };
      sectionId = header.id === "__no_section__" ? undefined : header.id;
      const sectionTasks = tasks.filter(
        (t) => (t.subSectionId ?? t.sectionId ?? "__no_section__") === header.id,
      );
      const minSort =
        sectionTasks.length > 0
          ? Math.min(...sectionTasks.map((t) => t.sortOrder ?? 0))
          : 1000;
      sortOrder = minSort - 1000;
    }

    createTask.mutate(
      { title: "New task", sectionId, sortOrder },
      { onSuccess: (task) => setSelectedTaskId(task.id), onError: tellNotAdded },
    );
  };

  const toggleCollapsed = useCallback(
    (taskId: string) => {
      setCollapsedIds((prev) => {
        const next = new Set(prev);
        if (next.has(taskId)) next.delete(taskId);
        else next.add(taskId);
        try {
          window.localStorage.setItem(
            `table-collapsed:${params.projectId}`,
            JSON.stringify([...next]),
          );
        } catch {
          /* ignore */
        }
        return next;
      });
    },
    [params.projectId],
  );
  const [editingCell, setEditingCell] = useState<{ taskId: string; field: string } | null>(null);
  const [editValue, setEditValue] = useState<unknown>("");
  const [showColumnsPanel, setShowColumnsPanel] = useState(false);

  // Local store for custom field values keyed by `${taskId}:${fieldId}`
  const [customValueMap, setCustomValueMap] = useState<Record<string, unknown>>({});

  useEffect(() => {
    const next: Record<string, unknown> = {};
    for (const t of rawTasks) {
      const rows = (t as { customValues?: { customFieldId: string; value: unknown }[] }).customValues;
      if (!rows) continue;
      for (const row of rows) {
        next[`${(t as { id: string }).id}:${row.customFieldId}`] = row.value;
      }
    }
    setCustomValueMap((prev) => ({ ...prev, ...next }));
  }, [rawTasks]);

  const getAssigneeName = useCallback(
    (id: string | null): string => {
      if (!id) return "";
      const m = members.find((mm) => mm.userId === id || mm.user.id === id);
      return m ? personName(m.user) : "Somebody";
    },
    [members],
  );

  const getCellDisplay = useCallback(
    (task: Task, col: ColumnState): string => {
      if (col.type === "custom") {
        const fieldId = col.key.slice(3);
        const v = customValueMap[`${task.id}:${fieldId}`];
        if (v == null || v === "") return "";
        if (Array.isArray(v)) return (v as unknown[]).map(String).join(", ");
        if (typeof v === "boolean") return v ? "Yes" : "No";
        return String(v);
      }
      switch (col.key) {
        case "title":
          return task.title;
        case "status": {
          const o = STATUS_OPTIONS.find((s) => s.value === task.status);
          return o?.label ?? task.status;
        }
        case "priority": {
          const o = PRIORITY_OPTIONS.find((s) => s.value === task.priority);
          return o?.label ?? task.priority;
        }
        case "assigneeId":
          return task.assigneeName ?? getAssigneeName(task.assigneeId);
        case "sectionId": {
          if (!task.sectionId) return "";
          const s = sections.find((x) => x.id === task.sectionId);
          return s?.name ?? "";
        }
        case "subSectionId": {
          if (!task.subSectionId) return "";
          const s = sections.find((x) => x.id === task.subSectionId);
          return s?.name ?? "";
        }
        case "dueDate":
          return formatDate(task.dueDate);
        case "startDate":
          return formatDate(task.startDate);
        case "tags":
          return task.tagLabels.join(", ");
        case "checklist":
          return task.checklistTotal > 0
            ? `${task.checklistCompleted}/${task.checklistTotal}`
            : "";
        case "estimate":
          return task.estimate != null ? String(task.estimate) : "";
        case "createdAt":
          return formatDate(task.createdAt);
        case "updatedAt":
          return formatDate(task.updatedAt);
        default:
          return "";
      }
    },
    [customValueMap, getAssigneeName, sections],
  );

  // Typed cell accessor for export. Date / number cells are returned as their
  // native type so the workbook can represent them faithfully. Everything else
  // delegates to `getCellDisplay` for the human-readable label.
  const getCellValue = useCallback(
    (taskLike: unknown, col: { key: string }): ExportCell => {
      const task = taskLike as Task;
      const colState: ColumnState = { key: col.key, label: "", type: "builtin", visible: true, width: 150 };
      const key = col.key;

      if (key.startsWith("cf_")) {
        const fieldId = key.slice(3);
        const raw = customValueMap[`${task.id}:${fieldId}`];
        if (raw === null || raw === undefined || raw === "") return { type: "empty" };
        if (typeof raw === "number") return { type: "number", value: raw };
        if (typeof raw === "string" && /^-?\d+(\.\d+)?$/.test(raw)) {
          return { type: "number", value: Number(raw) };
        }
        return { type: "text", value: String(raw) };
      }

      if (key === "dueDate" || key === "startDate" || key === "createdAt" || key === "updatedAt") {
        const raw = task[key as "dueDate" | "startDate" | "createdAt" | "updatedAt"];
        if (!raw) return { type: "empty" };
        const d = new Date(raw);
        return Number.isNaN(d.getTime()) ? { type: "empty" } : { type: "date", value: d };
      }

      if (key === "estimate") {
        return task.estimate != null
          ? { type: "number", value: task.estimate }
          : { type: "empty" };
      }

      const display = getCellDisplay(task, colState);
      return display ? { type: "text", value: display } : { type: "empty" };
    },
    [customValueMap, getCellDisplay],
  );

  const sortedTasks = useMemo(() => {
    if (!sort) return tasks;
    const arr = [...tasks];
    arr.sort((a, b) => {
      const colDef = columnState.find((c) => c.key === sort.field);
      const col: ColumnState =
        colDef ?? { key: sort.field, label: "", type: "builtin", visible: true, width: 150 };
      const aVal = getCellDisplay(a, col);
      const bVal = getCellDisplay(b, col);
      return sort.direction === "asc"
        ? aVal.localeCompare(bVal)
        : bVal.localeCompare(aVal);
    });
    return arr;
  }, [tasks, sort, columnState, getCellDisplay]);

  const tasksForHierarchy = useMemo(
    () =>
      tasks.map((t) => ({
        id: t.id,
        parentTaskId: t.parentTaskId,
        sortOrder: t.sortOrder,
        sectionId: t.sectionId,
        subSectionId: t.subSectionId,
        title: t.title,
      })),
    [tasks],
  );
  const hierarchy = useTaskHierarchy(params.projectId, tasksForHierarchy);

  const taskById = useMemo(() => {
    const m = new Map<string, Task>();
    for (const t of tasks) m.set(t.id, t);
    return m;
  }, [tasks]);

  const projectTree = useMemo(
    () => flattenProjectTree(sections, tasks),
    [sections, tasks],
  );

  const renderNodes = useMemo(() => {
    if (sort)
      return sortedTasks.map<ProjectTreeNode & { task: Task }>((t, i) => ({
        kind: "task" as const,
        id: t.id,
        parentId: t.parentTaskId ?? null,
        depth: 0,
        code: `${i + 1}`,
        hasChildren: false,
        ancestors: [],
        data: t,
        task: t,
      }));
    return projectTree
      .filter((n) => !n.ancestors.some((a) => collapsedIds.has(a)))
      .map((n) => {
        if (n.kind === "task") {
          const full = taskById.get(n.id);
          if (!full) return null;
          return { ...n, task: full };
        }
        return { ...n, task: null };
      })
      .filter(
        (x): x is ProjectTreeNode & { task: Task | null } => x !== null,
      );
  }, [sort, sortedTasks, projectTree, taskById, collapsedIds]);

  const hierarchyActive = sort === null;

  const toggleSort = (field: string) => {
    setSort((prev) => {
      if (prev?.field === field)
        return prev.direction === "asc" ? { field, direction: "desc" } : null;
      return { field, direction: "asc" };
    });
  };

  const startResize = useCallback(
    (col: string, startX: number) => {
      const startWidth = columnWidths[col] ?? catalogByKey.get(col)?.width ?? 150;
      const onMove = (e: MouseEvent) => {
        const diff = e.clientX - startX;
        const nextWidth = Math.max(80, startWidth + diff);
        setColumnWidths((prev) => {
          const next = { ...prev, [col]: nextWidth };
          return next;
        });
      };
      const onUp = () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
        setColumnWidths((prev) => {
          persistWidths(prev);
          return prev;
        });
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [columnWidths, catalogByKey, persistWidths],
  );

  const getRawValue = useCallback((task: Task, col: ColumnState): unknown => {
    if (col.type === "custom") {
      const fieldId = col.key.slice(3);
      return customValueMap[`${task.id}:${fieldId}`] ?? null;
    }
    switch (col.key) {
      case "title":
        return task.title;
      case "status":
        return task.status;
      case "priority":
        return task.priority;
      case "assigneeId":
        return task.assigneeId;
      case "sectionId":
        return task.sectionId ?? "";
      case "subSectionId":
        return task.subSectionId ?? "";
      case "dueDate":
        return toDateInputValue(task.dueDate);
      case "startDate":
        return toDateInputValue(task.startDate);
      default:
        return "";
    }
  }, [customValueMap]);

  const mayEditTask = (task: Task) => rights.mayEditTask(task, taskById);
  const isEditable = (task: Task, col: ColumnState): boolean => {
    if (!mayEditTask(task).allowed) return false;
    if (col.type === "custom") return true;
    return ["title", "status", "priority", "assigneeId", "sectionId", "subSectionId", "dueDate", "startDate"].includes(
      col.key,
    );
  };

  const startEdit = (task: Task, col: ColumnState) => {
    if (!isEditable(task, col)) return;
    setEditingCell({ taskId: task.id, field: col.key });
    setEditValue(getRawValue(task, col));
  };

  const cancelEdit = () => {
    setEditingCell(null);
    setEditValue("");
  };

  const commitBuiltinEdit = (taskId: string, field: string, value: unknown) => {
    const patch: Record<string, unknown> = {};
    if (field === "dueDate" || field === "startDate") {
      patch[field] = value ? new Date(value as string).toISOString() : null;
    } else if (field === "assigneeId") {
      patch[field] = value === "" ? null : value;
    } else if (field === "sectionId" || field === "subSectionId") {
      // The two belong together: a milestone brings its section, and another section leaves the milestone.
      const task = tasks.find((t) => t.id === taskId);
      if ((task?.[field] ?? null) !== value) {
        const above = field === "subSectionId" ? sections.find((s) => s.id === value)?.parentSectionId : undefined;
        if (field === "sectionId") Object.assign(patch, { sectionId: value, subSectionId: null });
        else Object.assign(patch, { subSectionId: value, ...(above ? { sectionId: above } : {}) });
      }
    } else {
      patch[field] = value;
    }
    if (Object.keys(patch).length > 0) updateTask.mutate({ taskId, data: patch });
    setEditingCell(null);
  };

  const commitCustomEdit = async (taskId: string, fieldId: string, value: unknown) => {
    const key = `${taskId}:${fieldId}`;
    const before = customValueMap[key];
    setCustomValueMap((prev) => ({ ...prev, [key]: value }));
    try {
      await api.patch(`/custom-fields/${fieldId}/values`, {
        values: [{ taskId, value }],
      });
    } catch (err) {
      setCustomValueMap((prev) => (Object.is(prev[key], value) ? { ...prev, [key]: before } : prev));
      toast("error", errorText(err, "The value could not be saved."));
    }
    setEditingCell(null);
  };

  const canExportXlsx = tasks.length <= 2000;
  const [isExporting, setIsExporting] = useState(false);
  const [showExportDialog, setShowExportDialog] = useState(false);

  const handleExportXlsx = async (options: ExportOptions) => {
    if (!canExportXlsx || isExporting) return;
    setIsExporting(true);
    try {
      // If the user wants checklists in the export but our current task list
      // wasn't fetched with them, refetch once before building the workbook.
      let checklistMap: Record<string, ChecklistItem[]> = {};
      if (options.includeChecklists) {
        const haveChecklists = tasks.some(
          (t) => t.checklistItems && t.checklistItems.length > 0,
        );
        if (haveChecklists) {
          for (const t of tasks) {
            if (t.checklistItems) checklistMap[t.id] = t.checklistItems;
          }
        } else {
          const fetched = await api.get<Record<string, unknown>[]>(
            `/projects/${params.projectId}/tasks?includeSubtasks=true&includeChecklists=true`,
          );
          for (const raw of fetched) {
            const items = raw["checklistItems"] as ChecklistItem[] | undefined;
            if (items && items.length > 0) {
              checklistMap[raw["id"] as string] = items;
            }
          }
        }
      }

      // Build columns. If the user wants the progress column appended for the
      // export, ensure `checklist` is included even when hidden in the UI.
      const baseCols = visibleColumns.filter((c) => c.key !== "title");
      const includeProgressColumn =
        options.includeChecklists && options.includeChecklistProgressColumn;
      const hasChecklistCol = baseCols.some((c) => c.key === "checklist");
      const exportCols = [
        ...baseCols.map((c) => ({ key: c.key, label: c.label, width: c.width ?? 150 })),
      ];
      if (includeProgressColumn && !hasChecklistCol) {
        exportCols.push({ key: "checklist", label: "Checklist", width: 110 });
      }

      await exportTasksToXlsx({
        project: {
          id: params.projectId,
          name: projectMeta?.name ?? "project",
        },
        nodes: renderNodes,
        visibleColumns: exportCols,
        getCellValue,
        hierarchyActive,
        getChecklistItems: options.includeChecklists
          ? (taskLike) => {
              const t = taskLike as Task;
              const items = checklistMap[t.id] ?? t.checklistItems ?? [];
              return items.map((i) => ({
                id: i.id,
                title: i.title,
                isCompleted: i.isCompleted,
                mandatory: i.mandatory,
              }));
            }
          : undefined,
      });
      setShowExportDialog(false);
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("Export to Excel failed", e);
    } finally {
      setIsExporting(false);
    }
  };

  const exportCSV = () => {
    const headers = visibleColumns.map((c) => c.label);
    const rows = sortedTasks.map((task) =>
      visibleColumns.map((col) => getCellDisplay(task, col)),
    );
    const csvContent = [headers, ...rows]
      .map((row) =>
        row.map(csvCell).join(","),
      )
      .join("\n");
    const blob = new Blob([csvContent], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "tasks.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleColumnsChange = (next: ColumnState[]) => {
    setColumnState(next);
    persistVisibility(next);
  };

  const resetColumns = () => {
    const next: ColumnState[] = catalog.map((c) => ({
      key: c.key,
      label: c.label,
      type: c.type,
      visible: c.defaultVisible,
      width: c.width,
    }));
    setColumnState(next);
    persistVisibility(next);
  };

  // Outside-click dismiss for edit cells via a ref on the editor wrapper
  const editorWrapperRef = useRef<HTMLDivElement | null>(null);

  const renderEditor = (task: Task, col: ColumnState) => {
    if (col.type === "custom") {
      const fieldId = col.key.slice(3);
      const field = (customFields ?? []).find((f) => f.id === fieldId);
      if (!field) return null;
      return (
        <div ref={editorWrapperRef} className="w-full">
          <FieldValueEditor
            field={field}
            value={editValue}
            onChange={(v: unknown) => {
              setEditValue(v);
              void commitCustomEdit(task.id, fieldId, v);
            }}
          />
        </div>
      );
    }

    const commonInput =
      "w-full bg-[var(--color-surface-2)] border border-[var(--color-accent)] rounded px-1.5 py-1 text-sm text-[var(--color-text)] outline-none";

    switch (col.key) {
      case "title":
        return (
          <input
            type="text"
            value={(editValue as string) ?? ""}
            onChange={(e) => setEditValue(e.target.value)}
            onBlur={() => commitBuiltinEdit(task.id, "title", editValue)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitBuiltinEdit(task.id, "title", editValue);
              if (e.key === "Escape") cancelEdit();
            }}
            autoFocus
            className={commonInput}
          />
        );
      case "status":
        return (
          <select
            value={(editValue as string) ?? ""}
            onChange={(e) => {
              setEditValue(e.target.value);
              commitBuiltinEdit(task.id, "status", e.target.value);
            }}
            onBlur={() => commitBuiltinEdit(task.id, "status", editValue)}
            onKeyDown={(e) => {
              if (e.key === "Escape") cancelEdit();
            }}
            autoFocus
            className={`${commonInput} appearance-none cursor-pointer`}
          >
            {STATUS_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        );
      case "priority":
        return (
          <select
            value={(editValue as string) ?? "NONE"}
            onChange={(e) => {
              setEditValue(e.target.value);
              commitBuiltinEdit(task.id, "priority", e.target.value);
            }}
            onBlur={() => commitBuiltinEdit(task.id, "priority", editValue)}
            onKeyDown={(e) => {
              if (e.key === "Escape") cancelEdit();
            }}
            autoFocus
            className={`${commonInput} appearance-none cursor-pointer`}
          >
            {PRIORITY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        );
      case "assigneeId":
        return (
          <MemberPicker
            members={members.map((m) => ({ userId: m.userId, name: personName(m.user), avatarUrl: null }))}
            value={task.assigneeId}
            onChange={(userId) => commitBuiltinEdit(task.id, "assigneeId", userId ?? "")}
            projectId={params.projectId}
            workspaceId={workspace?.id}
            defaultOpen
            onClose={cancelEdit}
          />
        );
      case "sectionId":
        return (
          <select
            value={(editValue as string) ?? ""}
            onChange={(e) => {
              setEditValue(e.target.value);
              commitBuiltinEdit(task.id, "sectionId", e.target.value || null);
            }}
            onBlur={() => commitBuiltinEdit(task.id, "sectionId", editValue || null)}
            onKeyDown={(e) => {
              if (e.key === "Escape") cancelEdit();
            }}
            autoFocus
            className={`${commonInput} appearance-none cursor-pointer`}
          >
            <option value="">No section</option>
            {sections.filter((s) => !s.parentSectionId).map((s) => (
              <option key={s.id} value={s.id}>{s.name}</option>
            ))}
          </select>
        );
      case "subSectionId":
        return (
          <select
            value={(editValue as string) ?? ""}
            onChange={(e) => {
              setEditValue(e.target.value);
              commitBuiltinEdit(task.id, "subSectionId", e.target.value || null);
            }}
            onBlur={() => commitBuiltinEdit(task.id, "subSectionId", editValue || null)}
            onKeyDown={(e) => {
              if (e.key === "Escape") cancelEdit();
            }}
            autoFocus
            className={`${commonInput} appearance-none cursor-pointer`}
          >
            <option value="">No sub-section</option>
            {sections.filter((s) => s.parentSectionId).map((s) => {
              const parent = sections.find((p) => p.id === s.parentSectionId);
              return (
                <option key={s.id} value={s.id}>{parent ? `${parent.name} / ` : ""}{s.name}</option>
              );
            })}
          </select>
        );
      case "dueDate":
      case "startDate":
        return (
          <input
            type="date"
            value={(editValue as string) ?? ""}
            onChange={(e) => setEditValue(e.target.value)}
            onBlur={() => commitBuiltinEdit(task.id, col.key, editValue)}
            onKeyDown={(e) => {
              if (e.key === "Enter") commitBuiltinEdit(task.id, col.key, editValue);
              if (e.key === "Escape") cancelEdit();
            }}
            autoFocus
            className={`${commonInput} [color-scheme:dark]`}
          />
        );
      default:
        return null;
    }
  };

  const visibleCount = visibleColumns.length;

  return (
    <>
      <div className="overflow-x-auto">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--color-border)]">
          <h2 className="text-sm font-medium text-[var(--color-text)]">Table View</h2>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setShowChecklistItems((v) => !v)}
              title={
                showChecklistItems
                  ? "Hide checklist items inline"
                  : "Show each task's checklist items as sub-rows"
              }
              className={`flex items-center gap-1 px-3 py-1.5 text-xs border border-[var(--color-border)] rounded-md transition-colors ${
                showChecklistItems
                  ? "text-[var(--color-text)] bg-[var(--color-surface-2)]"
                  : "text-[var(--color-text-muted)] hover:bg-[var(--color-surface-2)]"
              }`}
            >
              <ListChecks size={14} /> Checklist items
            </button>
            <button
              type="button"
              onClick={() => setShowColumnsPanel(true)}
              className="flex items-center gap-1 px-3 py-1.5 text-xs text-[var(--color-text-muted)] border border-[var(--color-border)] rounded-md hover:bg-[var(--color-surface-2)] transition-colors"
            >
              <Columns3 size={14} /> Columns
              <span className="ml-1 text-[10px] bg-[var(--color-surface-2)] px-1.5 py-0.5 rounded-full">
                {visibleCount}
              </span>
            </button>
            <button
              type="button"
              onClick={exportCSV}
              className="flex items-center gap-1 px-3 py-1.5 text-xs text-[var(--color-text-muted)] border border-[var(--color-border)] rounded-md hover:bg-[var(--color-surface-2)] transition-colors"
            >
              <Download size={14} /> Export CSV
            </button>
            <button
              type="button"
              onClick={() => setShowExportDialog(true)}
              disabled={!canExportXlsx || isExporting}
              title={
                !canExportXlsx
                  ? "Export limited to projects with 2,000 tasks or fewer"
                  : undefined
              }
              className="flex items-center gap-1 px-3 py-1.5 text-xs text-[var(--color-text-muted)] border border-[var(--color-border)] rounded-md hover:bg-[var(--color-surface-2)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {isExporting ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <FileSpreadsheet size={14} />
              )}{" "}
              {isExporting ? "Exporting…" : "Export to Excel"}
            </button>
          </div>
        </div>

        <table className="w-full border-collapse">
          <thead>
            <tr className="border-b border-[var(--color-border)]">
              {hierarchyActive && (
                <th className="w-8 px-2 py-2" />
              )}
              <th className="w-8 px-1 py-2" />
              <th className="w-20 px-2 py-2 text-left text-xs font-medium text-[var(--color-text-muted)] uppercase tracking-wider">
                #
              </th>
              {visibleColumns.map((col, i) => {
                const width = columnWidths[col.key] ?? col.width;
                return (
                  <th
                    key={col.key}
                    className={`relative px-3 py-2 text-left text-xs font-medium text-[var(--color-text-muted)] uppercase tracking-wider ${
                      i === 0 ? "sticky left-0 bg-[var(--color-surface)] z-10" : ""
                    }`}
                    style={{ width, minWidth: i === 0 ? 200 : 80 }}
                  >
                    <button
                      type="button"
                      onClick={() => toggleSort(col.key)}
                      className="flex items-center gap-1 hover:text-[var(--color-text)]"
                    >
                      {col.label}
                      <ArrowUpDown
                        size={12}
                        className={sort?.field === col.key ? "text-[var(--color-accent)]" : ""}
                      />
                    </button>
                    <div
                      className="absolute right-0 top-0 bottom-0 w-1 cursor-col-resize hover:bg-[var(--color-accent)]"
                      onMouseDown={(e) => startResize(col.key, e.clientX)}
                    />
                  </th>
                );
              })}
              <th className="px-3 py-2">
                {!rights.isGuest && (
                  <button
                    type="button"
                    onClick={() => setShowColumnsPanel(true)}
                    className="flex items-center gap-1 text-xs text-[var(--color-accent)] hover:text-[var(--color-accent-hover)]"
                  >
                    <Plus size={12} /> Add field
                  </button>
                )}
              </th>
            </tr>
          </thead>
          <DndContext
            sensors={hierarchy.sensors}
            collisionDetection={closestCenter}
            onDragEnd={(event) => {
              const { active, over } = event;
              if (!over) return;
              const activeType = (active.data.current as { type?: string } | undefined)?.type;
              const overType = (over.data.current as { type?: string } | undefined)?.type;

              // project-tree prefixes section ids: top-level sections come
              // through as "sec:<cuid>", milestones as "sub:<cuid>:<parent>".
              // Strip the prefix to get the real DB id before any service call.
              const stripPrefix = (id: string): string => {
                if (id.startsWith("sec:")) return id.slice(4);
                if (id.startsWith("sub:")) return id.split(":")[1] ?? id;
                return id;
              };

              // Section/milestone drag → reorder within same scope OR
              // reparent across scopes. Works whether the user drops on
              // another section header, a milestone, or even a task row
              // inside a different section.
              if (activeType === "section") {
                const activeData = active.data.current as { parentSectionId?: string | null; kind?: string } | undefined;
                const activeRealId = stripPrefix(active.id as string);
                const activeParent = activeData?.parentSectionId ?? null;

                // Figure out the over scope — which section / parent does
                // the drop target belong to?
                let overScopeParent: string | null = null;
                let overSiblingRealId: string | null = null;
                if (overType === "section") {
                  const overDataSection = over.data.current as { parentSectionId?: string | null; kind?: string } | undefined;
                  overScopeParent = overDataSection?.parentSectionId ?? null;
                  overSiblingRealId = stripPrefix(over.id as string);
                } else if (overType === "task") {
                  // Dropping a section/milestone on a task row in another
                  // section → use that task's section as the new parent.
                  const overTask = tasks.find((t) => t.id === over.id);
                  if (overTask) {
                    // If the task is in a milestone (subSectionId set) the
                    // active section becomes a sibling of that milestone —
                    // i.e. a child of the task's parent SECTION, not the
                    // milestone. Sections can't nest 3 levels deep.
                    overScopeParent = overTask.sectionId ?? null;
                  }
                }

                if (activeParent === overScopeParent) {
                  // Same scope — reorder. Need a sibling id to pivot
                  // around; if we don't have one (e.g. dropped on a task
                  // without a milestone sibling) skip.
                  if (!overSiblingRealId) return;
                  const next = computeSectionReorder(
                    sections as Array<{ id: string; sortOrder?: number | null; parentSectionId?: string | null }>,
                    activeRealId,
                    overSiblingRealId,
                  );
                  if (next) sectionReorder.mutate(next);
                  return;
                }

                // Cross-scope drop → reparent the active section to the
                // scope of the drop target.
                sectionReparent.mutate({
                  sectionId: activeRealId,
                  parentSectionId: overScopeParent,
                });
                return;
              }

              // Task drag dropped over a section/milestone row → move the
              // task into that section (override sectionId / subSectionId).
              if (activeType === "task" && overType === "section") {
                const overData = over.data.current as { kind?: "section" | "milestone"; parentSectionId?: string | null };
                const taskId = active.id as string;
                const overSectionId = stripPrefix(over.id as string);
                let sectionId: string | undefined;
                let subSectionId: string | null = null;
                if (overData.kind === "milestone") {
                  // Milestones live under a parent section — set sectionId to
                  // the parent and subSectionId to the milestone.
                  sectionId = overData.parentSectionId ?? undefined;
                  subSectionId = overSectionId;
                } else {
                  sectionId = overSectionId;
                  subSectionId = null;
                }
                if (sectionId) {
                  updateTask.mutate({ taskId, data: { sectionId, subSectionId } });
                }
                return;
              }

              // Otherwise: task-onto-task → existing hierarchy reorder.
              hierarchy.handleDragEnd(event);
            }}
          >
            <SortableContext
              items={renderNodes.map((n) => n.id)}
              strategy={verticalListSortingStrategy}
            >
              <tbody>
                {renderNodes.map((node, nodeIdx) => {
                  const nextNode = renderNodes[nodeIdx + 1];
                  const totalColsForInserter = visibleColumns.length + 3 + (hierarchyActive ? 1 : 0);
                  const inserter = !rights.mayCreateTask.allowed ? null : (
                    <tr key={`${node.id}-inserter`} className="group/inserter">
                      <td colSpan={totalColsForInserter} className="p-0 h-1.5 relative">
                        <button
                          type="button"
                          onClick={() => insertTaskAt(node, nextNode)}
                          className="absolute inset-0 flex items-center justify-center gap-1.5 opacity-0 group-hover/inserter:opacity-100 transition-opacity"
                          title="Add task here"
                        >
                          <span className="flex-1 border-t border-dashed border-[var(--color-accent)]/50" />
                          <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-[var(--color-accent)] text-white text-[10px] font-medium">
                            <Plus size={10} /> Add task
                          </span>
                          <span className="flex-1 border-t border-dashed border-[var(--color-accent)]/50" />
                        </button>
                      </td>
                    </tr>
                  );

                  if (node.kind !== "task") {
                    // Section / milestone header row
                    const s = node.data as {
                      id: string;
                      name: string;
                      color?: string | null;
                      isMilestone?: boolean;
                      parentSectionId?: string | null;
                    };
                    const isCollapsed = collapsedIds.has(node.id);
                    const totalCols = visibleColumns.length + 3 + (hierarchyActive ? 1 : 0);
                    const bg = node.kind === "milestone"
                      ? "rgba(124, 111, 247, 0.08)"
                      : "rgba(124, 111, 247, 0.14)";
                    // __no_section__ is a synthetic pseudo-section without a
                    // real DB row — it can't be reordered or dropped onto.
                    const isRealSection = s.id !== "__no_section__";
                    const canDrag = isRealSection;
                    const sectionRowContent = ({ dragHandleProps }: { dragHandleProps: React.HTMLAttributes<HTMLButtonElement> }) => (
                        <td colSpan={totalCols} className="px-3 py-2">
                          <div
                            className="flex items-center gap-2"
                            style={{ paddingLeft: node.depth * 24 }}
                          >
                            {canDrag && mayManageSections && (
                              <button
                                type="button"
                                {...dragHandleProps}
                                className="cursor-grab text-[var(--color-text-muted)] hover:text-[var(--color-text)] shrink-0 touch-none opacity-50 hover:opacity-100"
                                aria-label="Drag to reorder"
                                title="Drag to reorder"
                              >
                                <GripVertical size={14} />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => toggleCollapsed(node.id)}
                              className="text-[var(--color-text-muted)] hover:text-[var(--color-text)] shrink-0"
                              aria-label={isCollapsed ? "Expand" : "Collapse"}
                            >
                              {isCollapsed ? (
                                <ChevronRight size={14} />
                              ) : (
                                <ChevronDown size={14} />
                              )}
                            </button>
                            <span className="text-xs font-mono text-[var(--color-text-muted)] tabular-nums w-12 shrink-0">
                              {node.code}
                            </span>
                            <div
                              className="w-1.5 h-4 rounded-sm shrink-0"
                              style={{
                                backgroundColor: s.color ?? "var(--color-accent)",
                              }}
                            />
                            <button
                              type="button"
                              disabled={rights.isGuest || !isRealSection}
                              onClick={() => setEditingSection({
                                id: s.id,
                                name: s.name,
                                color: s.color ?? null,
                                isMilestone: s.isMilestone ?? false,
                                parentSectionId: s.parentSectionId ?? null,
                                description: (s as Record<string, unknown>).description as string | null ?? null,
                                startDate: (s as Record<string, unknown>).startDate as string | null ?? null,
                                dueDate: (s as Record<string, unknown>).dueDate as string | null ?? null,
                                assigneeId: (s as Record<string, unknown>).assigneeId as string | null ?? null,
                                estimateMinutes: (s as Record<string, unknown>).estimateMinutes as number | null ?? null,
                                teamId: (s as Record<string, unknown>).teamId as string | null ?? null,
                              })}
                              className="text-sm font-semibold text-[var(--color-text)] truncate hover:text-[var(--color-accent)] transition-colors"
                            >
                              {s.name}
                            </button>
                            <span className="text-[10px] uppercase tracking-wider text-[var(--color-text-muted)] bg-[var(--color-surface-2)] px-2 py-0.5 rounded-full">
                              {node.kind === "milestone" ? "Milestone" : "Section"}
                            </span>
                            {isRealSection && mayManageSections && (
                              <button
                                type="button"
                                onClick={() => void addMilestone(s.id)}
                                className="ml-auto text-xs text-[var(--color-text-muted)] hover:text-[var(--color-accent)] flex items-center gap-1"
                                title="Add milestone"
                              >
                                <Plus size={12} /> Milestone
                              </button>
                            )}
                          </div>
                        </td>
                    );
                    return (
                      <Fragment key={node.id}>
                        {canDrag ? (
                          <SortableSectionRow
                            sectionId={node.id}
                            kind={node.kind === "milestone" ? "milestone" : "section"}
                            parentSectionId={s.parentSectionId ?? null}
                            mayMove={mayManageSections}
                            bg={bg}
                          >
                            {sectionRowContent}
                          </SortableSectionRow>
                        ) : (
                          <tr className="border-b border-[var(--color-border)]" style={{ backgroundColor: bg }}>
                            {sectionRowContent({ dragHandleProps: {} as React.HTMLAttributes<HTMLButtonElement> })}
                          </tr>
                        )}
                        {inserter}
                      </Fragment>
                    );
                  }
                  const task = node.task as Task;
                  const depth = node.depth;
                  const code = node.code;
                  const hasChildren = node.hasChildren;
                  const isCollapsed = collapsedIds.has(task.id);
                  const mayEdit = mayEditTask(task);
                  const rowContent = ({
                    dragHandleProps,
                  }: {
                    dragHandleProps: React.HTMLAttributes<HTMLButtonElement>;
                  }) => (
                    <>
                      {hierarchyActive && (
                        <td className="w-8 px-2 align-middle">
                          <div className={!mayEdit.allowed ? "hidden" : "flex items-center gap-0.5 text-[var(--color-text-muted)]"}>
                            <button
                              type="button"
                              {...dragHandleProps}
                              className="cursor-grab hover:text-[var(--color-text)] touch-none"
                              aria-label="Drag to reorder"
                            >
                              <GripVertical size={14} />
                            </button>
                            <button
                              type="button"
                              onClick={() => hierarchy.handleOutdent(task.id)}
                              disabled={!hierarchy.canOutdent(task.id)}
                              className="opacity-0 group-hover:opacity-100 hover:text-[var(--color-text)] disabled:opacity-20 disabled:cursor-not-allowed"
                              aria-label="Outdent"
                            >
                              <ChevronLeft size={12} />
                            </button>
                            <button
                              type="button"
                              onClick={() => hierarchy.handleIndent(task.id)}
                              disabled={!hierarchy.canIndent(task.id)}
                              className="opacity-0 group-hover:opacity-100 hover:text-[var(--color-text)] disabled:opacity-20 disabled:cursor-not-allowed"
                              aria-label="Indent"
                            >
                              <ChevronRight size={12} />
                            </button>
                          </div>
                        </td>
                      )}
                      <td className="w-8 px-1 py-2 align-middle">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            e.preventDefault();
                            setSelectedTaskId(task.id);
                          }}
                          className="opacity-0 group-hover:opacity-100 p-1 rounded hover:bg-[var(--color-surface-2)] text-[var(--color-text-muted)] hover:text-[var(--color-accent)] transition-all"
                          title={mayEdit.allowed ? "Edit task" : `Open task. ${mayEdit.reason}`}
                          aria-label={mayEdit.allowed ? "Edit task" : "Open task"}
                        >
                          {mayEdit.allowed ? <Pencil size={12} /> : <Eye size={12} />}
                        </button>
                      </td>
                      <td
                        className="w-20 px-2 py-2 text-xs font-mono text-[var(--color-text-muted)] tabular-nums align-middle"
                      >
                        <div className="flex items-center gap-1">
                          {hasChildren ? (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleCollapsed(task.id);
                              }}
                              className="hover:text-[var(--color-text)] shrink-0"
                              aria-label={isCollapsed ? "Expand" : "Collapse"}
                            >
                              {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                            </button>
                          ) : (
                            <span className="w-[14px] shrink-0" />
                          )}
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              e.preventDefault();
                              openTask(task.id);
                            }}
                            className="hover:text-[var(--color-accent)] cursor-pointer"
                          >
                            {code}
                          </button>
                        </div>
                      </td>
                      {visibleColumns.map((col, i) => {
                        const display = getCellDisplay(task, col);
                        const isEditing =
                          editingCell?.taskId === task.id && editingCell?.field === col.key;
                        const width = columnWidths[col.key] ?? col.width;
                        const isTitleCol = col.key === "title";
                        const indentPad =
                          hierarchyActive && isTitleCol ? depth * 24 : undefined;
                        const isChecklist = col.key === "checklist";
                        return (
                          <td
                            key={col.key}
                            title={mayEdit.reason}
                            className={`px-3 py-2 text-sm text-[var(--color-text)] ${
                              !isChecklist && isEditable(task, col) ? "cursor-pointer" : ""
                            } ${
                              i === 0
                                ? "sticky left-0 bg-[var(--color-surface)] font-medium z-10"
                                : ""
                            }`}
                            onClick={(e) => {
                              if (isChecklist) {
                                e.stopPropagation();
                                return;
                              }
                              if (!isEditing) startEdit(task, col);
                            }}
                            style={{
                              width,
                              maxWidth: width,
                              paddingLeft:
                                indentPad !== undefined ? 12 + indentPad : undefined,
                            }}
                          >
                            {isChecklist ? (
                              <ViewOnly reason={mayEdit.reason}>
                              <ChecklistQuickAction
                                taskId={task.id}
                                totalHint={task.checklistTotal}
                                completedHint={task.checklistCompleted}
                                inlineItems={task.checklistItems}
                                compact={false}
                              />
                              </ViewOnly>
                            ) : isEditing ? (
                              renderEditor(task, col)
                            ) : isTitleCol ? (
                              <div className="flex flex-col gap-1">
                                <span className="truncate block">{display || "-"}</span>
                                {showChecklistItems &&
                                  (task.checklistItems?.length ?? 0) > 0 && (
                                    <ul
                                      className="ml-1 mt-0.5 space-y-0.5 border-l-2 border-[var(--color-border)] pl-2"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      {task.checklistItems!.map((item, idx) => (
                                        <li
                                          key={item.id}
                                          className="flex items-start gap-1.5 text-xs"
                                        >
                                          <span className="font-mono text-[10px] text-[var(--color-text-muted)] tabular-nums w-10 shrink-0 pt-0.5">
                                            {`${code}.c${idx + 1}`}
                                          </span>
                                          <input
                                            type="checkbox"
                                            checked={item.isCompleted}
                                            disabled={!mayEdit.allowed}
                                            aria-label={item.title}
                                            onChange={(e) => {
                                              e.stopPropagation();
                                              void api
                                                .patch(
                                                  `/tasks/${task.id}/checklist/${item.id}`,
                                                  { isCompleted: !item.isCompleted },
                                                )
                                                .then(() => {
                                                  void queryClient.invalidateQueries({
                                                    queryKey: ["tasks", params.projectId],
                                                  });
                                                  void queryClient.invalidateQueries({
                                                    queryKey: ["task", task.id],
                                                  });
                                                })
                                                .catch((err: unknown) => toast("error", errorText(err, "The item could not be saved.")));
                                            }}
                                            className="mt-0.5 rounded border-[var(--color-border)] accent-[var(--color-accent)]"
                                          />
                                          <span
                                            className={`flex-1 ${
                                              item.isCompleted
                                                ? "line-through text-[var(--color-text-muted)]"
                                                : "text-[var(--color-text)]"
                                            }`}
                                          >
                                            {item.title}
                                            {item.mandatory && (
                                              <span className="ml-1 text-[9px] uppercase tracking-wider text-[var(--color-warning)]">
                                                MAND
                                              </span>
                                            )}
                                          </span>
                                        </li>
                                      ))}
                                    </ul>
                                  )}
                              </div>
                            ) : (
                              <span className="truncate block">{display || "-"}</span>
                            )}
                          </td>
                        );
                      })}
                      <td />
                    </>
                  );
                  return (
                    <Fragment key={task.id}>
                      <SortableRow
                        taskId={task.id}
                        mayMove={hierarchyActive && mayEdit.allowed}
                        depth={depth}
                      >
                        {rowContent}
                      </SortableRow>
                      {inserter}
                    </Fragment>
                  );
                })}
                <tr>
                  <td
                    colSpan={visibleColumns.length + 3 + (hierarchyActive ? 1 : 0)}
                    className="px-3 py-1"
                  >
                    <div className="flex items-center gap-4">
                      {rights.mayCreateTask.allowed && (
                      <button
                        type="button"
                        onClick={() =>
                          createTask.mutate(
                            { title: "New task", sectionId: sections[0]?.id },
                            { onSuccess: (task) => setSelectedTaskId(task.id), onError: tellNotAdded },
                          )
                        }
                        className="flex items-center gap-1 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-accent)]"
                      >
                        <Plus size={12} /> Add task
                      </button>
                      )}
                      {mayManageSections && (
                      <button
                        type="button"
                        onClick={() => void addSection()}
                        className="flex items-center gap-1 text-xs text-[var(--color-text-muted)] hover:text-[var(--color-accent)]"
                      >
                        <Plus size={12} /> Add section
                      </button>
                      )}
                    </div>
                  </td>
                </tr>
              </tbody>
            </SortableContext>
          </DndContext>
        </table>
      </div>

      {showColumnsPanel && (
        <>
          <div
            className="fixed inset-0 bg-black/40 z-40"
            onClick={() => setShowColumnsPanel(false)}
          />
          <div className="fixed top-0 right-0 h-full w-80 bg-[var(--color-surface)] border-l border-[var(--color-border)] z-50 flex flex-col shadow-2xl">
            <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--color-border)]">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold text-[var(--color-text)]">Columns</h2>
                <span className="text-[10px] text-[var(--color-text-muted)] bg-[var(--color-surface-2)] px-1.5 py-0.5 rounded-full">
                  {visibleCount} visible
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowColumnsPanel(false)}
                className="p-1 text-[var(--color-text-muted)] hover:text-[var(--color-text)] rounded transition-colors"
              >
                <X size={16} />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3">
              <ColumnSettings columns={columnState} onChange={handleColumnsChange} />
            </div>
            <div className="flex items-center justify-between px-4 py-3 border-t border-[var(--color-border)]">
              <button
                type="button"
                onClick={resetColumns}
                className="text-xs text-[var(--color-text-muted)] hover:text-[var(--color-text)] transition-colors"
              >
                Reset to Default
              </button>
              <button
                type="button"
                onClick={() => setShowColumnsPanel(false)}
                className="px-3 py-1.5 text-sm font-medium text-white bg-[var(--color-accent)] hover:bg-[var(--color-accent-hover)] rounded-md transition-colors"
              >
                Done
              </button>
            </div>
          </div>
        </>
      )}

      {selectedTaskId && (
        <Suspense>
          <TaskDetailPanel taskId={selectedTaskId} onClose={() => setSelectedTaskId(null)} />
        </Suspense>
      )}

      {editingSection && (
        <SectionDetailPanel
          section={{ ...editingSection, projectId: params.projectId }}
          onClose={() => setEditingSection(null)}
        />
      )}

      {showExportDialog && (
        <ExportOptionsDialog
          isExporting={isExporting}
          onConfirm={(opts) => void handleExportXlsx(opts)}
          onClose={() => setShowExportDialog(false)}
        />
      )}
    </>
  );
}

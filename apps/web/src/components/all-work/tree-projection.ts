import type {
  CombinedWorkspaceTree,
  ProjectNode,
  SectionNode,
  SubSectionNode,
  TaskNode,
  RowDescriptor,
} from "@axon/shared-types";

type ProjectionState = {
  showSections: boolean;
  showSubSections: boolean;
  showTasks: boolean;
  collapsedProjectIds: string[];
  collapsedSectionIds: string[];
};

/**
 * Pure function. Flattens the nested workspace tree into an ordered list of
 * RowDescriptors suitable for rendering in a flat list or table.
 *
 * Handles all 8 combinations of the 3 global toggles plus per-node collapse.
 * When a parent level is hidden, its children "fly up" to the grandparent
 * (or root). When Tasks is OFF, only group rows are emitted, and each group's
 * `totalTasks` / `completedTasks` is used by the renderer to show counts.
 */
export function projectTree(
  tree: CombinedWorkspaceTree,
  state: ProjectionState,
): RowDescriptor[] {
  const rows: RowDescriptor[] = [];
  const collapsedProjects = new Set(state.collapsedProjectIds);
  const collapsedSections = new Set(state.collapsedSectionIds);

  for (const project of tree.projects) {
    // Always emit project row
    rows.push({ kind: "project", node: project, depth: 0 });

    if (collapsedProjects.has(project.id)) continue;

    if (state.showSections) {
      for (const section of project.sections) {
        rows.push({ kind: "section", node: section, projectId: project.id, depth: 1 });

        if (collapsedSections.has(section.id)) continue;

        if (state.showSubSections) {
          for (const sub of section.subSections) {
            rows.push({
              kind: "subSection",
              node: sub,
              sectionId: section.id,
              projectId: project.id,
              depth: 2,
            });

            if (collapsedSections.has(sub.id)) continue;

            if (state.showTasks) {
              for (const task of sub.tasks) {
                rows.push({ kind: "task", node: task, depth: 3 });
              }
            }
          }
          // Tasks directly in this section (not in a sub-section)
          if (state.showTasks) {
            for (const task of section.tasks) {
              rows.push({ kind: "task", node: task, depth: 2 });
            }
          }
        } else {
          // Sub-sections hidden: their tasks fly up to the section
          if (state.showTasks) {
            for (const task of section.tasks) {
              rows.push({ kind: "task", node: task, depth: 2 });
            }
            for (const sub of section.subSections) {
              for (const task of sub.tasks) {
                rows.push({ kind: "task", node: task, depth: 2 });
              }
            }
          }
        }
      }
      // Root tasks (not in any section) → under project when sections are shown
      if (state.showTasks) {
        for (const task of project.rootTasks) {
          rows.push({ kind: "task", node: task, depth: 1 });
        }
      }
    } else {
      // Sections hidden: all tasks fly directly under the project
      if (state.showTasks) {
        const allTasks = collectAllTasks(project);
        for (const task of allTasks) {
          rows.push({ kind: "task", node: task, depth: 1 });
        }
      }
    }
  }

  return rows;
}

function collectAllTasks(project: ProjectNode): TaskNode[] {
  const tasks: TaskNode[] = [...project.rootTasks];
  for (const section of project.sections) {
    tasks.push(...section.tasks);
    for (const sub of section.subSections) {
      tasks.push(...sub.tasks);
    }
  }
  return tasks;
}

/**
 * Apply client-side filter + sort on the projected rows.
 * Only task rows are filtered; group rows are kept if they have matching
 * descendants (or if Tasks toggle is OFF, group rows are always kept).
 */
export function filterAndSortRows(
  rows: RowDescriptor[],
  filters: {
    search?: string;
    status?: string[];
    priority?: string[];
    assigneeIds?: string[];
    tagIds?: string[];
  },
  sort: { field: string; direction: "asc" | "desc" },
): RowDescriptor[] {
  const hasFilter =
    filters.search ||
    filters.status?.length ||
    filters.priority?.length ||
    filters.assigneeIds?.length ||
    filters.tagIds?.length;

  if (!hasFilter) {
    return applySortToTasks(rows, sort);
  }

  // Collect matching task IDs, then include group rows that have matching tasks
  const matchingTaskIds = new Set<string>();
  const matchingProjectIds = new Set<string>();
  const matchingSectionIds = new Set<string>();

  for (const row of rows) {
    if (row.kind !== "task") continue;
    const t = row.node;
    if (filters.search && !t.title.toLowerCase().includes(filters.search.toLowerCase())) continue;
    if (filters.status?.length && !filters.status.includes(t.status)) continue;
    if (filters.priority?.length && !filters.priority.includes(t.priority)) continue;
    if (filters.assigneeIds?.length && (!t.assigneeId || !filters.assigneeIds.includes(t.assigneeId))) continue;
    if (filters.tagIds?.length) {
      const taskTagIds = new Set(t.tags?.map((tg) => tg.id) ?? []);
      if (!filters.tagIds.some((id) => taskTagIds.has(id))) continue;
    }
    matchingTaskIds.add(t.id);
    matchingProjectIds.add(t.projectId);
    if (t.sectionId) matchingSectionIds.add(t.sectionId);
    if (t.subSectionId) matchingSectionIds.add(t.subSectionId);
  }

  const filtered = rows.filter((row) => {
    if (row.kind === "task") return matchingTaskIds.has(row.node.id);
    if (row.kind === "project") return matchingProjectIds.has(row.node.id);
    if (row.kind === "section") return matchingSectionIds.has(row.node.id);
    if (row.kind === "subSection") return matchingSectionIds.has(row.node.id);
    return true;
  });

  return applySortToTasks(filtered, sort);
}

function applySortToTasks(
  rows: RowDescriptor[],
  sort: { field: string; direction: "asc" | "desc" },
): RowDescriptor[] {
  // Sort only task rows within each group — preserve the group ordering.
  // For simplicity in v1, we sort the entire flat list of tasks regardless of
  // group boundaries (workspace-wide sort as described in FR-004).
  const groups: RowDescriptor[] = [];
  let taskBuffer: Array<RowDescriptor & { kind: "task" }> = [];

  const flushTasks = () => {
    if (taskBuffer.length === 0) return;
    taskBuffer.sort((a, b) => {
      const av = taskSortValue(a.node, sort.field);
      const bv = taskSortValue(b.node, sort.field);
      if (av < bv) return sort.direction === "asc" ? -1 : 1;
      if (av > bv) return sort.direction === "asc" ? 1 : -1;
      return 0;
    });
    groups.push(...taskBuffer);
    taskBuffer = [];
  };

  for (const row of rows) {
    if (row.kind === "task") {
      taskBuffer.push(row as RowDescriptor & { kind: "task" });
    } else {
      flushTasks();
      groups.push(row);
    }
  }
  flushTasks();

  return groups;
}

function taskSortValue(task: TaskNode, field: string): string | number {
  switch (field) {
    case "title": return task.title.toLowerCase();
    case "status": return task.status;
    case "priority": return priorityOrdinal(task.priority);
    case "dueDate": return task.dueDate ?? "9999";
    case "assigneeName": return (task.assigneeName ?? "zzz").toLowerCase();
    case "projectName": return task.projectName.toLowerCase();
    case "updatedAt": return task.updatedAt;
    default: return task.updatedAt;
  }
}

function priorityOrdinal(p: string): number {
  const map: Record<string, number> = { URGENT: 0, HIGH: 1, MEDIUM: 2, LOW: 3, NONE: 4 };
  return map[p] ?? 5;
}

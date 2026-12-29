import { personName } from "./person-name";
type TaskRecord = Record<string, unknown>;

export type GroupColumn = {
  key: string;
  label: string;
  color?: string;
  order: number;
};

export type GroupByConfig = {
  field: string;
  columns: GroupColumn[];
  getTaskColumn: (task: TaskRecord) => string;
  getUpdatePayload: (columnKey: string) => Record<string, unknown>;
};

/** Sentinel group key for tasks with no section (matches kanban `NO_SECTION_ID`). */
export const NO_SECTION_GROUP_KEY = "__none__";

export const STATUS_COLUMNS: GroupColumn[] = [
  { key: "todo", label: "To Do", color: "#888884", order: 0 },
  { key: "in_progress", label: "In Progress", color: "#60A5FA", order: 1 },
  { key: "in_review", label: "In Review", color: "#FBBF24", order: 2 },
  { key: "done", label: "Done", color: "#34D399", order: 3 },
  { key: "blocked", label: "Blocked", color: "#F87171", order: 4 },
  { key: "cancelled", label: "Cancelled", color: "#6B7280", order: 5 },
];

export const PRIORITY_COLUMNS: GroupColumn[] = [
  { key: "URGENT", label: "Urgent", color: "#F87171", order: 0 },
  { key: "HIGH", label: "High", color: "#FB923C", order: 1 },
  { key: "MEDIUM", label: "Medium", color: "#FBBF24", order: 2 },
  { key: "LOW", label: "Low", color: "#60A5FA", order: 3 },
  { key: "NONE", label: "None", color: "#888884", order: 4 },
];

type Section = { id: string; name: string; color: string | null; parentSectionId?: string | null; sortOrder?: number };
type Member = { id: string; userId: string; user: { id: string; name: string | null; email: string } };
type CustomField = { id: string; name: string; type: string; config: Record<string, unknown> | null };

const AVATAR_COLORS = [
  "#7C6FF7", "#34D399", "#F87171", "#60A5FA", "#FBBF24",
  "#A78BFA", "#FB923C", "#2DD4BF", "#F472B6", "#818CF8",
];

function hashColor(str: string): string {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
  }
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length] ?? "#7C6FF7";
}

export function getGroupByConfig(
  field: string,
  sections: Section[],
  members: Member[],
  customFields: CustomField[],
  /** The tasks to group. Their assignees can be people who are not in `members`: a guest sees only some of them. */
  tasks: readonly TaskRecord[] = [],
): GroupByConfig {
  if (field === "status") {
    return {
      field,
      columns: STATUS_COLUMNS,
      getTaskColumn: (task) => (task["status"] as string) ?? "todo",
      getUpdatePayload: (columnKey) => ({ status: columnKey }),
    };
  }

  if (field === "priority") {
    return {
      field,
      columns: PRIORITY_COLUMNS,
      getTaskColumn: (task) => (task["priority"] as string) ?? "NONE",
      getUpdatePayload: (columnKey) => ({ priority: columnKey }),
    };
  }

  if (field === "assignee") {
    const memberColumns: GroupColumn[] = [
      { key: "_unassigned", label: "Unassigned", color: "#6B7280", order: 0 },
    ];
    members.forEach((m, i) => {
      memberColumns.push({
        key: m.userId,
        label: personName(m.user),
        color: hashColor(m.userId),
        order: i + 1,
      });
    });
    const known = new Set(memberColumns.map((column) => column.key));
    for (const task of tasks) {
      const key = task["assigneeId"] as string | null | undefined;
      if (!key || known.has(key)) continue;
      known.add(key);
      const assignee = task["assignee"] as { name?: string | null } | null | undefined;
      memberColumns.push({ key, label: assignee?.name ?? "Somebody", color: hashColor(key), order: memberColumns.length });
    }
    return {
      field,
      columns: memberColumns,
      getTaskColumn: (task) => {
        const assigneeId = task["assigneeId"] as string | null;
        return assigneeId ?? "_unassigned";
      },
      getUpdatePayload: (columnKey) => ({
        assigneeId: columnKey === "_unassigned" ? null : columnKey,
      }),
    };
  }

  if (field.startsWith("cf_")) {
    const fieldId = field.slice(3);
    const cf = customFields.find((f) => f.id === fieldId);
    const options = (cf?.config?.["options"] as { value: string; label: string; color?: string }[] | undefined) ?? [];
    const columns: GroupColumn[] = [
      { key: "_none", label: "No value", color: "#6B7280", order: 0 },
    ];
    options.forEach((opt, i) => {
      columns.push({
        key: opt.value,
        label: opt.label,
        color: opt.color,
        order: i + 1,
      });
    });
    return {
      field,
      columns,
      getTaskColumn: (task) => {
        const values = task["customFieldValues"] as { fieldId: string; value: string }[] | undefined;
        const match = values?.find((v) => v.fieldId === fieldId);
        return match?.value ?? "_none";
      },
      getUpdatePayload: (columnKey) => ({
        customFieldValues: [{ fieldId, value: columnKey === "_none" ? null : columnKey }],
      }),
    };
  }

  // Default: section-based with sub-section support
  const sectionColumns: GroupColumn[] = [
    { key: NO_SECTION_GROUP_KEY, label: "No section", color: "#888884", order: -1 },
  ];
  let order = 0;

  const topLevel = sections.filter((s) => !s.parentSectionId).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  for (const parent of topLevel) {
    sectionColumns.push({ key: parent.id, label: parent.name, color: parent.color ?? "#888884", order: order++ });
    const children = sections.filter((s) => s.parentSectionId === parent.id).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    for (const child of children) {
      sectionColumns.push({ key: child.id, label: `  ${child.name}`, color: child.color ?? parent.color ?? "#888884", order: order++ });
    }
  }

  const orphans = sections.filter((s) => s.parentSectionId && !sections.some((p) => p.id === s.parentSectionId));
  for (const o of orphans) {
    sectionColumns.push({ key: o.id, label: o.name, color: o.color ?? "#888884", order: order++ });
  }

  return {
    field: "section",
    columns: sectionColumns,
    getTaskColumn: (task) => {
      const subSectionId = task["subSectionId"] as string | null;
      if (subSectionId) return subSectionId;
      const sectionId = task["sectionId"] as string | null;
      return sectionId ?? NO_SECTION_GROUP_KEY;
    },
    getUpdatePayload: (columnKey) => {
      if (columnKey === NO_SECTION_GROUP_KEY) {
        return { sectionId: null, subSectionId: null };
      }
      const section = sections.find((s) => s.id === columnKey);
      if (section?.parentSectionId) {
        return { sectionId: section.parentSectionId, subSectionId: columnKey };
      }
      return { sectionId: columnKey, subSectionId: null };
    },
  };
}

export function groupTasksByField(
  tasks: TaskRecord[],
  config: GroupByConfig,
): Map<string, TaskRecord[]> {
  const groups = new Map<string, TaskRecord[]>();
  for (const col of config.columns) {
    groups.set(col.key, []);
  }
  for (const task of tasks) {
    const key = config.getTaskColumn(task);
    const existing = groups.get(key);
    if (existing) {
      existing.push(task);
    } else {
      groups.set(key, [task]);
    }
  }
  return groups;
}

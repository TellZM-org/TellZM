import { z } from "zod";

// ─── Preference shape (persisted in UserPreference) ─────────

export const AllWorkPreferenceSchema = z.object({
  showSections: z.boolean().default(true),
  showSubSections: z.boolean().default(true),
  showTasks: z.boolean().default(true),
  collapsedProjectIds: z.array(z.string()).default([]),
  collapsedSectionIds: z.array(z.string()).default([]),
  filters: z.object({
    status: z.array(z.string()).optional(),
    priority: z.array(z.string()).optional(),
    assigneeIds: z.array(z.string()).optional(),
    tagIds: z.array(z.string()).optional(),
    dueRange: z.object({
      from: z.string().optional(),
      to: z.string().optional(),
    }).optional(),
    search: z.string().optional(),
    showProcessTemplates: z.boolean().default(true),
    projectIds: z.array(z.string()).optional(),
  }).prefault({}),
  sort: z.object({
    field: z.enum(["title", "status", "priority", "dueDate", "assigneeName", "projectName", "updatedAt"]).default("updatedAt"),
    direction: z.enum(["asc", "desc"]).default("desc"),
  }).prefault({}),
  visibleColumns: z.array(z.string()).optional(),
});

export type AllWorkPreference = z.infer<typeof AllWorkPreferenceSchema>;

export const ALL_WORK_PREFERENCE_DEFAULTS: AllWorkPreference = {
  showSections: true,
  showSubSections: true,
  showTasks: true,
  collapsedProjectIds: [],
  collapsedSectionIds: [],
  filters: { showProcessTemplates: true },
  sort: { field: "updatedAt", direction: "desc" },
};

// ─── Combined tree (returned by API) ────────────────────────

export type TaskNode = {
  kind: "task";
  id: string;
  title: string;
  status: string;
  priority: string;
  creatorId: string;
  /** The task above. Left out where that one can be closed to the person. */
  parentTaskId?: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
  assigneeAvatarUrl: string | null;
  dueDate: string | null;
  projectId: string;
  projectName: string;
  sectionId: string | null;
  subSectionId: string | null;
  customValues: Record<string, unknown>;
  updatedAt: string;
  tags?: Array<{ id: string; name: string; color: string | null }>;
};

export type SubSectionNode = {
  kind: "subSection";
  id: string;
  name: string;
  sortOrder: number;
  totalTasks: number;
  completedTasks: number;
  tasks: TaskNode[];
};

export type SectionNode = {
  kind: "section";
  id: string;
  name: string;
  color: string | null;
  sortOrder: number;
  isMilestone: boolean;
  totalTasks: number;
  completedTasks: number;
  subSections: SubSectionNode[];
  tasks: TaskNode[];
};

export type ProjectNode = {
  kind: "project";
  id: string;
  name: string;
  slug: string;
  color: string | null;
  isProcessTemplate: boolean;
  teamId: string | null;
  totalTasks: number;
  completedTasks: number;
  sections: SectionNode[];
  rootTasks: TaskNode[];
};

export type UnionCustomField = {
  id: string;
  name: string;
  type: string;
  options?: Array<{ value: string; label: string; color: string | null }>;
  sources: Array<{ projectId: string; projectName: string; customFieldId: string }>;
};

export type CombinedWorkspaceTree = {
  projects: ProjectNode[];
  unionCustomFields: UnionCustomField[];
};

// ─── Row descriptor (client-side projection output) ─────────

export type RowDescriptor =
  | { kind: "project"; node: ProjectNode; depth: 0 }
  | { kind: "section"; node: SectionNode; projectId: string; depth: 1 }
  | { kind: "subSection"; node: SubSectionNode; sectionId: string; projectId: string; depth: 2 }
  | { kind: "task"; node: TaskNode; depth: number };

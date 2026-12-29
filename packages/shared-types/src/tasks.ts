import { z } from "zod";

export const CreateTaskSchema = z.object({
  projectId: z.string(),
  /** Can name a milestone, too: the task then goes into it and into the section above it. */
  sectionId: z.string().optional(),
  subSectionId: z.string().optional(),
  parentTaskId: z.string().optional(),
  teamId: z.string().optional(),
  title: z.string().min(1).max(500),
  description: z.unknown().optional(),
  status: z.string().min(1).default("todo"),
  priority: z.enum(["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"]).optional(),
  assigneeId: z.string().optional(),
  dueDate: z.string().datetime().optional(),
  startDate: z.string().datetime().optional(),
  sortOrder: z.number().optional(),
  estimateMinutes: z.number().positive().optional(),
});

export type CreateTaskInput = z.output<typeof CreateTaskSchema>;

export const UpdateTaskSchema = z.object({
  title: z.string().min(1).max(500).optional(),
  description: z.unknown().optional(),
  status: z.string().min(1).optional(),
  priority: z.enum(["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"]).optional(),
  assigneeId: z.string().nullable().optional(),
  dueDate: z.string().datetime().nullable().optional(),
  startDate: z.string().datetime().nullable().optional(),
  sortOrder: z.number().optional(),
  estimateMinutes: z.number().positive().nullable().optional(),
  sectionId: z.string().nullable().optional(),
  subSectionId: z.string().nullable().optional(),
  teamId: z.string().nullable().optional(),
});

export type UpdateTaskInput = z.infer<typeof UpdateTaskSchema>;

export const MoveTaskSchema = z.object({
  sectionId: z.string().nullable().optional(),
  subSectionId: z.string().nullable().optional(),
  projectId: z.string().optional(),
  sortOrder: z.number(),
  /** Directly beside this task, in place of `sortOrder`: many tasks share one, and nothing fits between them. */
  nextTo: z.object({ taskId: z.string(), side: z.enum(["before", "after"]) }).optional(),
  parentTaskId: z.string().nullable().optional(),
});

export type MoveTaskInput = z.infer<typeof MoveTaskSchema>;

/** The most tasks of one bulk request. A screen sends more in parts. */
export const BULK_TASKS_MAX = 50;

export const BulkTaskSchema = z.object({
  action: z.enum(["move", "assign", "set_status", "set_priority", "delete", "duplicate"]),
  taskIds: z.array(z.string()).min(1).max(BULK_TASKS_MAX),
  payload: z.record(z.string(), z.unknown()).default({}),
});

export type BulkTaskInput = z.output<typeof BulkTaskSchema>;

export const CreateTaskLinkSchema = z.object({
  targetTaskId: z.string(),
  linkType: z.enum(["BLOCKS", "BLOCKED_BY", "DUPLICATES", "RELATED", "DEPENDS_ON"]),
});

export type CreateTaskLinkInput = z.infer<typeof CreateTaskLinkSchema>;

// Process Management (feature 031): conditional rule shape — kept inline here to
// avoid a circular import between tasks.ts and process.ts.
const _ChecklistConditionalRule = z
  .object({
    dependsOn: z.string(),
    operator: z.enum(["CHECKED", "UNCHECKED"]),
  })
  .nullable();

export const CreateChecklistItemSchema = z.object({
  title: z.string().min(1).max(500),
  sortOrder: z.number().optional(),
  isRecurring: z.boolean().default(false),
  dueDate: z.string().datetime().optional(),
  assigneeId: z.string().optional(),
  mandatory: z.boolean().optional(),
  conditionalRule: _ChecklistConditionalRule.optional(),
});

export type CreateChecklistItemInput = z.output<typeof CreateChecklistItemSchema>;

export const UpdateChecklistItemSchema = z.object({
  title: z.string().min(1).max(500).optional(),
  isCompleted: z.boolean().optional(),
  sortOrder: z.number().optional(),
  dueDate: z.string().datetime().nullable().optional(),
  assigneeId: z.string().nullable().optional(),
  mandatory: z.boolean().optional(),
  conditionalRule: _ChecklistConditionalRule.optional(),
});

export type UpdateChecklistItemInput = z.infer<typeof UpdateChecklistItemSchema>;

export const ReorderChecklistSchema = z.object({
  items: z.array(z.object({
    id: z.string(),
    sortOrder: z.number(),
  })).min(1),
});

export type ReorderChecklistInput = z.infer<typeof ReorderChecklistSchema>;

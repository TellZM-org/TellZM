import { z } from "zod";

// System field definitions for auto-creation
export const GTD_SYSTEM_FIELDS = [
  { name: "Title", type: "text", isPrimary: true, sortOrder: 0, config: { type: "text" as const } },
  { name: "Description", type: "long_text", sortOrder: 1, config: { type: "long_text" as const } },
  { name: "Status", type: "select", sortOrder: 2, config: { type: "select" as const, options: [
    { id: "todo", label: "To Do", color: "#888884" },
    { id: "in_progress", label: "In Progress", color: "#60A5FA" },
    { id: "done", label: "Done", color: "#34D399" },
    { id: "waiting", label: "Waiting", color: "#FBBF24" },
    { id: "someday", label: "Someday", color: "#888884" },
  ]}},
  { name: "Priority", type: "select", sortOrder: 3, config: { type: "select" as const, options: [
    { id: "urgent", label: "Urgent", color: "#F87171" },
    { id: "high", label: "High", color: "#FB923C" },
    { id: "medium", label: "Medium", color: "#FBBF24" },
    { id: "low", label: "Low", color: "#60A5FA" },
    { id: "none", label: "None", color: "#888884" },
  ]}},
  { name: "Start Date", type: "date", sortOrder: 4, config: { type: "date" as const } },
  { name: "Due Date", type: "date", sortOrder: 5, config: { type: "date" as const } },
  { name: "Checklist", type: "checklist", sortOrder: 6, config: { type: "checklist" as const } },
  { name: "Bucket", type: "relation", sortOrder: 7, config: { type: "relation" as const, targetTableId: "", inverseFieldId: null, targetType: "bucket" } },
  { name: "Workspace", type: "relation", sortOrder: 8, config: { type: "relation" as const, targetTableId: "", inverseFieldId: null, targetType: "workspace" } },
  { name: "Project", type: "relation", sortOrder: 9, config: { type: "relation" as const, targetTableId: "", inverseFieldId: null, targetType: "project" } },
  { name: "Tags", type: "multi_select", sortOrder: 10, config: { type: "multi_select" as const, options: [] } },
  { name: "Notes", type: "long_text", sortOrder: 11, config: { type: "long_text" as const } },
] as const;

// Checklist item shape
export const ChecklistItemSchema = z.object({
  text: z.string().max(500),
  checked: z.boolean(),
});
export type ChecklistItem = z.output<typeof ChecklistItemSchema>;

export const ChecklistValueSchema = z.array(ChecklistItemSchema).max(100);
export type ChecklistValue = z.output<typeof ChecklistValueSchema>;

// GTD table DTO
export type GtdTableDTO = {
  tableId: string;
  name: string;
  workspaceId: string;
  fieldCount: number;
  viewCount: number;
  recordCount: number;
};

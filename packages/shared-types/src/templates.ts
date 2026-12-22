import { z } from "zod";

// ─── Variable Binding Types ──────────────────────────────────

export const BindingSourceSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("parent_variable"), key: z.string() }),
  z.object({ type: z.literal("expression"), expr: z.string() }),
  z.object({ type: z.literal("literal"), value: z.unknown().optional() }),
  z.object({ type: z.literal("dynamic_option"), field: z.string() }),
]);

export type BindingSource = z.output<typeof BindingSourceSchema>;

export const VariableBindingSchema = z.object({
  childVariableKey: z.string(),
  source: BindingSourceSchema,
});

export type VariableBinding = z.output<typeof VariableBindingSchema>;

// ─── Dynamic Option Types ──────────────────────────────────

export const DynamicOptionSchema = z.object({
  value: z.string(),
  label: z.string(),
  icon: z.string().optional(),
  variableOverrides: z.record(z.string(), z.unknown()),
});

export type DynamicOption = z.output<typeof DynamicOptionSchema>;

// ─── Component CRUD Schemas ──────────────────────────────────

export const InclusionModeSchema = z.enum(["ALWAYS", "OPTIONAL", "DYNAMIC"]);
export type InclusionMode = z.output<typeof InclusionModeSchema>;

export const ComponentOutputSchema = z.enum(["PROJECT", "SECTION", "TASK_GROUP"]);
export type ComponentOutput = z.output<typeof ComponentOutputSchema>;

export const CreateComponentSchema = z.object({
  childTemplateId: z.string(),
  key: z.string(),
  label: z.string(),
  inclusionMode: InclusionModeSchema.default("ALWAYS"),
  outputMode: ComponentOutputSchema.default("PROJECT"),
  sortOrder: z.number().int().default(0),
  variableBindings: z.array(VariableBindingSchema).default([]),
  dynamicOptions: z.array(DynamicOptionSchema).optional(),
  minSelections: z.number().int().default(0),
  maxSelections: z.number().int().default(1),
});

export type CreateComponentInput = z.output<typeof CreateComponentSchema>;

export const UpdateComponentSchema = z.object({
  label: z.string().optional(),
  inclusionMode: InclusionModeSchema.optional(),
  outputMode: ComponentOutputSchema.optional(),
  sortOrder: z.number().int().optional(),
  variableBindings: z.array(VariableBindingSchema).optional(),
  dynamicOptions: z.array(DynamicOptionSchema).optional(),
  minSelections: z.number().int().optional(),
  maxSelections: z.number().int().optional(),
});

export type UpdateComponentInput = z.output<typeof UpdateComponentSchema>;

export const ReorderComponentsSchema = z.object({
  components: z.array(z.object({
    id: z.string(),
    sortOrder: z.number().int(),
  })),
});

export type ReorderComponentsInput = z.output<typeof ReorderComponentsSchema>;

// ─── Instantiation Schemas ──────────────────────────────────

export const InstantiateTemplateSchema = z.object({
  workspaceId: z.string(),
  name: z.string().optional(),
  variables: z.record(z.string(), z.unknown()).default({}),
  componentChoices: z.record(z.string(), z.union([
    z.boolean(),
    z.array(z.string()),
  ])).default({}),
  startDate: z.string().optional(),
  assignRandomly: z.boolean().optional(),
});

export type InstantiateTemplateInput = z.output<typeof InstantiateTemplateSchema>;

// ─── Preview Types ──────────────────────────────────────────

export type PreviewSection = {
  name: string;
  taskCount: number;
  sampleTasks: string[];
};

export type PreviewComponent = {
  key: string;
  label: string;
  outputMode: string;
  sections: PreviewSection[];
  taskCount: number;
};

export type TemplatePreview = {
  rootProject: {
    name: string;
    sections: PreviewSection[];
  };
  components: PreviewComponent[];
  totals: {
    projects: number;
    sections: number;
    tasks: number;
  };
};

// ─── Template Structure Types ──────────────────────────────────

export type TemplateStructureTask = {
  key: string;
  parentKey?: string;
  title: string;
  description?: unknown;
  status: string;
  priority: string;
  relativeStartDays?: number;
  relativeDueDays?: number;
  sortOrder: number;
  checklistItems?: { title: string; isRecurring: boolean; relativeDueDays?: number }[];
  recurrenceConfig?: Record<string, unknown>;
  customFieldValues?: Record<string, unknown>;
};

export type TemplateStructureSection = {
  key: string;
  name: string;
  sortOrder: number;
  tasks: TemplateStructureTask[];
};

export type TemplateStructure = {
  sections: TemplateStructureSection[];
  customFields?: { name: string; type: string; config?: unknown; sortOrder: number; isRequired: boolean }[];
  workflowIds?: string[];
};

// ─── Expression Context ──────────────────────────────────────

export type ExpressionContext = {
  variables: Record<string, unknown>;
  today: Date;
  workspace?: { name: string; id: string };
  project?: { name: string; id: string } | null;
};

import { z } from "zod";

// ─── Variable Types ────────────────────────────────────────────

export const TEMPLATE_VARIABLE_TYPES = [
  "text", "number", "date", "user", "table-record", "currency", "select",
] as const;
export type TemplateVariableType = (typeof TEMPLATE_VARIABLE_TYPES)[number];

export type TemplateVariableDef = {
  key: string;
  type: TemplateVariableType;
  label: string;
  labelAr?: string;
  description?: string;
  default?: unknown;
  required: boolean;
  options?: string[];
  validation?: { min?: number; max?: number; pattern?: string };
};

// ─── Action Types ──────────────────────────────────────────────

export const TEMPLATE_ACTION_TYPES = [
  "create_project", "create_records", "create_tasks", "schedule_routine", "add_members",
  "create_table", "create_routine", "bind_embeds",
] as const;
export type TemplateActionType = (typeof TEMPLATE_ACTION_TYPES)[number];

export type TemplateActionDef = {
  type: TemplateActionType;
  config: Record<string, unknown>;
  order: number;
  outputKey?: string;
};

// ─── Conditional Rules ─────────────────────────────────────────

export const CONDITION_OPERATORS = [
  "=", "!=", ">", "<", ">=", "<=", "contains", "is_empty", "is_not_empty",
] as const;
export type PageConditionOperator = (typeof CONDITION_OPERATORS)[number];

export type ConditionalRule = {
  blockPosition: number;
  variable: string;
  operator: PageConditionOperator;
  value?: unknown;
  label?: string;
};

// ─── Automation Types ──────────────────────────────────────────

export const AUTOMATION_TRIGGER_TYPES = [
  "page.created", "page.updated", "page.property_changed",
  "page.status_changed", "page.published",
  "button.clicked", "form.submitted", "schedule.fired",
] as const;
export type AutomationTriggerType = (typeof AUTOMATION_TRIGGER_TYPES)[number];

export const AUTOMATION_ACTION_TYPES = [
  "create_task", "update_record", "send_notification",
  "move_page", "change_status", "call_webhook",
  "instantiate_template", "create_project", "create_base_record",
  "schedule_routine", "send_email", "post_to_space",
] as const;
export type AutomationActionType = (typeof AUTOMATION_ACTION_TYPES)[number];

export type AutomationActionDef = {
  type: AutomationActionType;
  config: Record<string, unknown>;
  order: number;
};

// ─── Form Block ────────────────────────────────────────────────

export type FormFieldType =
  | "text"
  | "textarea"
  | "number"
  | "email"
  | "date"
  | "url"
  | "phone"
  | "select"
  | "multi_select"
  | "checkbox"
  | "table_group"
  | "checklist"
  | "approval"
  | "lookup"
  | "formula"
  | "variable"
  | "steps"
  | "attachment";

// Live read-only lookup against a workspace OptionSource. When `keyFieldKey`'s
// value matches an option's `value`, the looked-up column is rendered and
// written to the form values bag (so formulas can reference it).
export type LookupConfig = {
  optionSourceId: string;
  keyFieldKey: string;        // sibling form field whose value matches OptionSource.value
  column: string;             // "label" | "value" | <extraColumn alias>
};

// Numeric expression over sibling field values: e.g. "{{segment_size}} *
// {{conversion_rate}} * {{avg_order_value}}". Read-only display.
export type FormulaConfig = {
  expression: string;
  decimals?: number;          // round to N decimals (default 2)
  prefix?: string;            // e.g. "$ " or "SAR "
  suffix?: string;            // e.g. " %"
};

// Hidden field whose resolved value is exposed as {{<key>}} to formulas /
// lookups but never rendered to the respondent. `mode: "text"` stores the
// literal as the value; `mode: "formula"` evaluates the expression like a
// formula field.
export type VariableConfig = {
  mode: "text" | "formula";
  value: string;              // literal text OR formula expression
};

// Repeating text input (steps). Stored as string[]. Authors can configure how
// many empty inputs to start with and how many per row.
export type StepsConfig = {
  defaultCount?: number;      // default 3
  perRow?: number;            // default 3
  itemPlaceholder?: string;
};

// Attachment field — uploads files inline as base64 dataUrls (cap ~2MB on
// the API side). Each file in the value bag is referenced by `fileId` so
// the audit log can link added/removed/replaced events back to the same
// logical attachment over its lifetime.
// Renamed from `AttachmentValue` to avoid clashing with the BaseField
// AttachmentValue in `base.ts`.
export type FormAttachmentValue = {
  fileId: string;
  fileName: string;
  mimeType: string;
  size: number;
  dataUrl?: string;
  storageUrl?: string;
  uploadedAt?: string;
};

export type AttachmentConfig = {
  maxFiles?: number;          // default 10
  maxFileSizeMB?: number;     // default 2
  accept?: string;            // <input type="file" accept="...">
};

export type TableGroupConfig = {
  subFields: FormFieldDef[];  // field definitions for each row
  minRows: number;
  maxRows: number;
  defaultRows: number;
  reorderable: boolean;
  allowAddRemove: boolean;
  rowLabelTemplate?: string;  // e.g. "Button {{index}}" or "{{Type}} — {{Title}}"
  childTableId?: string;      // auto-created child BaseTable ID
};

export type ChecklistConfig = {
  items: {
    label: string;
    mandatory: boolean;
    owner?: string;                            // role key or user id
    width?: "full" | "1/2" | "1/3" | "1/4";    // grid width within the parent field
  }[];
  blockSubmitUntilComplete: boolean;
};

export type ApprovalConfig = {
  ownerFieldKey?: string;    // form field that resolves to the approver user
  ownerRole?: string;        // workspace role
  ownerUserId?: string;      // specific user
  actions: ("approve" | "reject" | "request_changes")[];
  locksSection?: string;     // section slug to lock on approval
};

export type FormFieldDef = {
  key: string;
  type: FormFieldType;
  label: string;
  labelAr?: string;                     // Arabic field label; shown when the form language is 'ar' (falls back to `label`)
  required: boolean;
  options?: string[];
  optionsAr?: string[];                 // Arabic option labels, index-aligned with `options`; the submitted value stays the English `options[i]`
  optionSourceId?: string;              // bind to a workspace OptionSource (resolves at render time)
  // When set on a select/multi_select bound to an OptionSource, the submitted
  // value is `selectedOption.extra[returnExtraColumn]` instead of the option's
  // primary value. Use to surface a canonical id / lookup key while still
  // showing a friendly label and keeping cascade filters working on the
  // primary value column. Ignored when no optionSourceId is set or the
  // selected option has no matching extra column (falls back to primary value).
  returnExtraColumn?: string;
  // Companion to `returnExtraColumn` — overrides the option label rendered in
  // the dropdown / chip. When set on a select/multi_select bound to an
  // OptionSource, the displayed label is `selectedOption.extra[displayExtraColumn]`
  // instead of the option's primary label. Falls back to the primary label
  // when the alias is missing on a particular option. Useful when respondents
  // should see a friendly extra column (e.g. account_name) while the
  // submitted value can be controlled separately via `returnExtraColumn`.
  displayExtraColumn?: string;
  placeholder?: string;
  placeholderAr?: string;               // Arabic placeholder; shown when the form language is 'ar'
  tableGroupConfig?: TableGroupConfig;  // only for type=table_group
  checklistConfig?: ChecklistConfig;    // only for type=checklist
  approvalConfig?: ApprovalConfig;      // only for type=approval
  lookupConfig?: LookupConfig;          // only for type=lookup
  formulaConfig?: FormulaConfig;        // only for type=formula
  variableConfig?: VariableConfig;      // only for type=variable
  stepsConfig?: StepsConfig;            // only for type=steps
  attachmentConfig?: AttachmentConfig;  // only for type=attachment
  width?: "full" | "1/2" | "1/3" | "1/4";  // preferred over legacy columnSpan
  hidden?: boolean;                     // skip rendering on the form (computed fields still run)
  /** For `select` only — render as radio group instead of `<select>`. Default: dropdown. */
  display?: "dropdown" | "radio";
  /** Layout for radio `select` options and `multi_select` checkboxes. Default: vertical. */
  optionsLayout?: "vertical" | "horizontal";
  /** For `multi_select` — max number of selections. Absent = unlimited. */
  maxSelect?: number;
};

export type FormBlockProps = {
  title?: string;
  description?: string;
  fields: FormFieldDef[];
  targetType: "base_table" | "template";
  targetId: string;
  fieldMappings: { formFieldKey: string; targetFieldId: string }[];
  notifyOwner: boolean;
  submitLabel: string;
  successMessage: string;
};

// ─── DTOs ──────────────────────────────────────────────────────

export type PageTemplateCategoryDTO = {
  id: string;
  name: string;
  nameAr?: string | null;
  slug: string;
  icon?: string | null;
  sortOrder: number;
  parentId?: string | null;
  templateCount?: number;
};

export type PageTemplateDTO = {
  id: string;
  workspaceId?: string | null;
  sourcePageId?: string | null;
  name: string;
  description?: string | null;
  icon?: string | null;
  coverImageUrl?: string | null;
  categoryId?: string | null;
  category?: PageTemplateCategoryDTO | null;
  locale: string;
  visibility: string;
  status: string;
  currentVersion: number;
  installCount: number;
  tags: string[];
  authorId: string;
  authorName?: string;
  createdAt: string;
  updatedAt: string;
  versions?: PageTemplateVersionDTO[];
  currentVersionData?: PageTemplateVersionDTO;
  /** Only in the answer for one template: whether the caller may change it, and make it public (spec 088). */
  mayChange?: boolean;
  mayMakePublic?: boolean;
};

export type PageTemplateVersionDTO = {
  id: string;
  templateId: string;
  version: number;
  blocks: unknown[];
  variables: TemplateVariableDef[];
  actions: TemplateActionDef[];
  conditions: ConditionalRule[];
  changelog?: string | null;
  publishedAt: string;
};

export type TemplateInstanceDTO = {
  id: string;
  pageId: string;
  templateId: string;
  versionId: string;
  templateName?: string;
  currentVersion?: number;
  instanceVersion?: number;
  variableValues: Record<string, unknown>;
  upgradeStatus: string;
  dismissedVersion?: number | null;
  createdAt: string;
};

export type PageScheduleDTO = {
  id: string;
  workspaceId: string;
  templateId: string;
  templateName?: string;
  versionId?: string | null;
  name: string;
  cronExpression: string;
  timezone: string;
  variableExpressions: Record<string, unknown>;
  targetParentPageId?: string | null;
  targetProjectId?: string | null;
  isActive: boolean;
  lastRunAt?: string | null;
  nextRunAt?: string | null;
  consecutiveFailures: number;
  createdById: string;
  createdAt: string;
};

export type PageAutomationDTO = {
  id: string;
  pageId: string;
  name: string;
  triggerType: AutomationTriggerType;
  triggerConfig: Record<string, unknown>;
  actions: AutomationActionDef[];
  isActive: boolean;
  createdById: string;
  createdAt: string;
  updatedAt: string;
};

export type PageAutomationLogDTO = {
  id: string;
  automationId: string;
  triggerEvent: Record<string, unknown>;
  results: { type: string; status: string; output?: unknown; error?: string }[];
  status: string;
  durationMs: number;
  executedAt: string;
};

export type FormSubmissionDTO = {
  id: string;
  pageId: string;
  blockId: string;
  submitterId: string;
  submitterName?: string;
  values: Record<string, unknown>;
  targetType: string;
  targetId: string;
  resultRecordId?: string | null;
  resultPageId?: string | null;
  createdAt: string;
};

export type ActionResultDTO = {
  type: string;
  status: "ok" | "error" | "skipped";
  /** `leftOut`: how many people of a new routine are no active members and were left out. */
  output?: unknown;
  error?: string;
  /** The person may not do this step; `error` says why (spec 088). */
  code?: "FORBIDDEN";
};

// ─── Zod Schemas ───────────────────────────────────────────────

export const createPageTemplateSchema = z.object({
  sourcePageId: z.string(),
  name: z.string().min(1).max(200),
  description: z.string().max(1000).optional(),
  icon: z.string().optional(),
  categoryId: z.string().optional(),
  locale: z.string().default("en"),
  tags: z.array(z.string()).default([]),
});
export type CreatePageTemplateInput = z.infer<typeof createPageTemplateSchema>;

export const updatePageTemplateSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(1000).optional(),
  icon: z.string().optional(),
  coverImageUrl: z.string().optional(),
  categoryId: z.string().nullable().optional(),
  locale: z.string().optional(),
  tags: z.array(z.string()).optional(),
  visibility: z.enum(["workspace", "organization", "public"]).optional(),
  status: z.enum(["draft", "published", "pending_review"]).optional(),
});
export type UpdatePageTemplateInput = z.infer<typeof updatePageTemplateSchema>;

export const publishVersionSchema = z.object({
  blocks: z.array(z.record(z.string(), z.unknown())),
  variables: z.array(z.record(z.string(), z.unknown())),
  actions: z.array(z.record(z.string(), z.unknown())),
  conditions: z.array(z.record(z.string(), z.unknown())),
  changelog: z.string().max(500).optional(),
});
export type PublishVersionInput = z.infer<typeof publishVersionSchema>;

export const instantiateTemplateSchema = z.object({
  variableValues: z.record(z.string(), z.unknown()),
  parentPageId: z.string().optional(),
  projectId: z.string().optional(),
  idempotencyKey: z.string().optional(),
});
export type InstantiatePageTemplateInput = z.infer<typeof instantiateTemplateSchema>;

export const createPageScheduleSchema = z.object({
  templateId: z.string(),
  name: z.string().min(1).max(200),
  cronExpression: z.string(),
  timezone: z.string(),
  variableExpressions: z.record(z.string(), z.unknown()),
  targetParentPageId: z.string().optional(),
  targetProjectId: z.string().optional(),
});
export type CreatePageScheduleInput = z.infer<typeof createPageScheduleSchema>;

export const updatePageScheduleSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  cronExpression: z.string().optional(),
  timezone: z.string().optional(),
  variableExpressions: z.record(z.string(), z.unknown()).optional(),
  isActive: z.boolean().optional(),
  /** The version of the template to use from now on. Only its maker, whose rights the steps use, can accept one. */
  acceptVersionId: z.string().optional(),
  /** An owner or an admin goes on with the schedule of somebody who left, in their own name. */
  takeOver: z.boolean().optional(),
});
export type UpdatePageScheduleInput = z.infer<typeof updatePageScheduleSchema>;

export const createPageAutomationSchema = z.object({
  name: z.string().min(1).max(200),
  triggerType: z.enum(AUTOMATION_TRIGGER_TYPES as unknown as [string, ...string[]]),
  triggerConfig: z.record(z.string(), z.unknown()).default({}),
  actions: z.array(z.object({
    type: z.enum(AUTOMATION_ACTION_TYPES as unknown as [string, ...string[]]),
    config: z.record(z.string(), z.unknown()),
    order: z.number(),
  })),
});
export type CreatePageAutomationInput = z.infer<typeof createPageAutomationSchema>;

export const updatePageAutomationSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  triggerType: z.enum(AUTOMATION_TRIGGER_TYPES as unknown as [string, ...string[]]).optional(),
  triggerConfig: z.record(z.string(), z.unknown()).optional(),
  actions: z.array(z.object({
    type: z.enum(AUTOMATION_ACTION_TYPES as unknown as [string, ...string[]]),
    config: z.record(z.string(), z.unknown()),
    order: z.number(),
  })).optional(),
  isActive: z.boolean().optional(),
});
export type UpdatePageAutomationInput = z.infer<typeof updatePageAutomationSchema>;

export const submitFormSchema = z.object({
  values: z.record(z.string(), z.unknown()),
});
export type SubmitFormInput = z.infer<typeof submitFormSchema>;

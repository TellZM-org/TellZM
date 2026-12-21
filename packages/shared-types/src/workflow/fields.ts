import { z } from "zod";

// Field descriptors (spec 080, R1 and R7).
//
// A trigger or action describes its settings as a list of config fields. The
// canvas renders each kind with one generic input, so a new kind needs one
// entry here and one renderer. A condition field is a typed path that a
// trigger offers for conditions and placeholders; its kind decides which
// operators apply (conditions.ts).

export const CONFIG_FIELD_KINDS = [
  // Project and task structure. `section` and `status` depend on `project`.
  "project",
  "section",
  "status",
  // People.
  "member",
  "members",
  // Spaces, forms and data tables.
  "space",
  "spaceField",
  "form",
  "formField",
  "table",
  "tableField",
  // A row of a table. Its text may hold placeholders; a plain id must be a row of the `dependsOn` table.
  "record",
  // Webhook endpoints.
  "inboundEndpoint",
  "outboundEndpoint",
  // Other workspace items.
  "workflow",
  "subCalendar",
  "processTemplate",
  "projectTemplate",
  "page",
  // A page template the workspace may use: its own, or a public published one.
  "pageTemplate",
  // Task labels and custom fields.
  "tag",
  "customField",
  // Text.
  "text",
  "templateText",
  "longTemplateText",
  // Values.
  "dateExpression",
  "duration",
  "schedule",
  "number",
  "boolean",
  "choice",
  "keyValue",
] as const;

export type ConfigFieldKind = (typeof CONFIG_FIELD_KINDS)[number];

export const ConfigFieldKindSchema = z.enum(CONFIG_FIELD_KINDS);

/** Kinds whose choices follow the project a rule is scoped to. */
export const PROJECT_DEPENDENT_KINDS: readonly ConfigFieldKind[] = ["section", "status"];

export const ConfigFieldSchema = z.object({
  key: z.string().min(1).max(64),
  label: z.string().min(1).max(120),
  kind: ConfigFieldKindSchema,
  required: z.boolean(),
  // The key of the field whose value scopes this one, for example `project` for `section`.
  dependsOn: z.string().min(1).max(64).optional(),
  // True when the field's text (or, for a key-value field, its values) accepts placeholders.
  // The template kinds are templated without this flag.
  templated: z.boolean().optional(),
  // How a placeholder's value is escaped where the field is rendered (placeholders.ts).
  // `html` for an email body, `json` for text inside a JSON template, `none` for plain
  // text. Unset means "none". Header values and addresses stay "none".
  escape: z.enum(["html", "json", "none"]).optional(),
});

export type ConfigField = z.infer<typeof ConfigFieldSchema>;

/** Whether a field's values accept `{{…}}` placeholders: a template kind, or a field flagged `templated`. */
export function isTemplatedField(field: ConfigField): boolean {
  return field.kind === "templateText" || field.kind === "longTemplateText" || field.templated === true;
}

export const CONDITION_FIELD_KINDS = [
  "text",
  "number",
  "date",
  "datetime",
  "choice",
  "list",
  "person",
  "people",
  "boolean",
  "changed",
] as const;

export type ConditionFieldKind = (typeof CONDITION_FIELD_KINDS)[number];

export const ConditionFieldKindSchema = z.enum(CONDITION_FIELD_KINDS);

export const ConditionFieldSchema = z.object({
  // A dotted path, for example `task.status` or `task.customFields.<fieldId>`.
  path: z.string().min(1).max(200),
  label: z.string().min(1).max(120),
  kind: ConditionFieldKindSchema,
});

export type ConditionField = z.infer<typeof ConditionFieldSchema>;

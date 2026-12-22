import { z } from "zod";
import { resolveSelectOptionId, type BaseField, type FieldType, type FieldTypeConfig, type FieldValue } from "@axon/shared-types";

// Zod validator per FieldTypeConfig variant (Decision in data-model.md §Validation rules).
const SelectOptionSchema = z.object({
  id: z.string().min(1).max(80),
  label: z.string().min(1).max(80),
  color: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
});

export const FieldTypeConfigSchema: z.ZodType<FieldTypeConfig> = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text") }),
  z.object({ type: z.literal("long_text") }),
  z.object({
    type: z.literal("number"),
    precision: z.number().int().min(0).max(10).optional(),
    prefix: z.string().max(10).optional(),
    suffix: z.string().max(10).optional(),
  }),
  z.object({ type: z.literal("date") }),
  z.object({ type: z.literal("datetime") }),
  z.object({ type: z.literal("checkbox") }),
  z.object({
    type: z.literal("select"),
    options: z.array(SelectOptionSchema).max(200),
    sourceTableId: z.string().optional(),
    sourceLabelFieldId: z.string().optional(),
    optionsMode: z.enum(["inline", "linked"]).optional(),
    cachedLabels: z.record(z.string(), z.string()).optional(),
  }),
  z.object({
    type: z.literal("multi_select"),
    options: z.array(SelectOptionSchema).max(200),
    sourceTableId: z.string().optional(),
    sourceLabelFieldId: z.string().optional(),
    optionsMode: z.enum(["inline", "linked"]).optional(),
    cachedLabels: z.record(z.string(), z.string()).optional(),
  }),
  z.object({ type: z.literal("user") }),
  z.object({
    type: z.literal("attachment"),
    maxSizeMb: z.number().positive().max(1000).optional(),
    maxFiles: z.number().int().positive().max(50).optional(),
    accept: z.string().max(200).optional(),
  }),
  z.object({
    type: z.literal("relation"),
    targetTableId: z.string(),
    cardinality: z.enum(["single", "multi", "many_to_many"]),
    inverseFieldId: z.string().nullish(),
    targetType: z.string().optional(),
  }),
  z.object({ type: z.literal("checklist") }),
  z.object({ type: z.literal("url") }),
  z.object({ type: z.literal("email") }),
  z.object({ type: z.literal("rich_text") }),
  z.object({
    type: z.literal("formula"),
    expression: z.string().min(1).max(4096),
    returnType: z.enum(["number", "string", "boolean", "date"]).optional(),
  }),
]);

export const FIELD_TYPES: readonly FieldType[] = [
  "text",
  "long_text",
  "rich_text",
  "number",
  "date",
  "datetime",
  "checkbox",
  "select",
  "multi_select",
  "user",
  "attachment",
  "relation",
  "checklist",
  "url",
  "email",
  "formula",
];

export type ValidationResult =
  | { ok: true; coerced: FieldValue }
  | { ok: false; reason: string };

/**
 * Strict value validation on write. No silent coercion — the caller (createRecord /
 * patchRecord) rejects any value that can't match the field's type. Coercion only
 * runs during explicit field-type-change operations (see base-field.service.ts).
 */
export function validateValue(field: BaseField, value: unknown): ValidationResult {
  if (value === null || value === undefined) return { ok: true, coerced: null };

  switch (field.type) {
    case "text":
    case "long_text": {
      if (typeof value !== "string") return { ok: false, reason: "expected string" };
      if (field.type === "text" && value.length > 500)
        return { ok: false, reason: "text value exceeds 500 chars" };
      if (field.type === "long_text" && value.length > 100_000)
        return { ok: false, reason: "long_text value exceeds 100000 chars" };
      return { ok: true, coerced: value };
    }
    case "rich_text": {
      if (typeof value === "string") return { ok: true, coerced: value };
      if (typeof value === "object" && value !== null) return { ok: true, coerced: value as FieldValue };
      return { ok: false, reason: "expected string or JSON object" };
    }
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value))
        return { ok: false, reason: "expected finite number" };
      return { ok: true, coerced: value };
    }
    case "date":
    case "datetime": {
      if (typeof value !== "string") return { ok: false, reason: "expected ISO string" };
      const ts = Date.parse(value);
      if (Number.isNaN(ts)) return { ok: false, reason: "invalid ISO datetime" };
      return { ok: true, coerced: value };
    }
    case "checkbox": {
      if (typeof value !== "boolean") return { ok: false, reason: "expected boolean" };
      return { ok: true, coerced: value };
    }
    case "select": {
      if (typeof value !== "string") return { ok: false, reason: "expected option id" };
      const cfg = field.config;
      if (cfg.type !== "select") return { ok: false, reason: "config/type mismatch" };
      // Linked fields draw their options from another table at read time, so
      // the inline list stored in cfg.options doesn't reflect valid values.
      // Accept any string id and let resolution surface orphans visually.
      const linked = cfg.optionsMode === "linked" || (cfg.optionsMode === undefined && !!cfg.sourceTableId);
      if (linked) return { ok: true, coerced: value };
      const resolved = resolveSelectOptionId(field, value);
      if (!resolved) return { ok: false, reason: `unknown option: ${value}` };
      return { ok: true, coerced: resolved };
    }
    case "multi_select": {
      if (!Array.isArray(value) || !value.every((v) => typeof v === "string"))
        return { ok: false, reason: "expected string[]" };
      const cfg = field.config;
      if (cfg.type !== "multi_select") return { ok: false, reason: "config/type mismatch" };
      const linked = cfg.optionsMode === "linked" || (cfg.optionsMode === undefined && !!cfg.sourceTableId);
      if (!linked) {
        const texts = value as string[];
        const bad = texts.filter((text) => !resolveSelectOptionId(field, text));
        if (bad.length > 0) return { ok: false, reason: `unknown options: ${bad.join(",")}` };
        return { ok: true, coerced: [...new Set(texts.map((text) => resolveSelectOptionId(field, text)!))] };
      }
      return { ok: true, coerced: value as string[] };
    }
    case "user": {
      if (
        typeof value === "object" &&
        value !== null &&
        "userId" in value &&
        typeof (value as { userId: unknown }).userId === "string"
      ) {
        return { ok: true, coerced: value as { userId: string } };
      }
      return { ok: false, reason: "expected { userId: string }" };
    }
    case "attachment": {
      // A media cell holds either a single attachment (legacy shape) or a
      // list of them — the media editor writes the list form.
      const isOne = (v: unknown): boolean =>
        typeof v === "object" &&
        v !== null &&
        "attachmentId" in v &&
        "url" in v &&
        "filename" in v &&
        "sizeBytes" in v;
      if (Array.isArray(value)) {
        if (value.every(isOne)) return { ok: true, coerced: value as FieldValue };
        return { ok: false, reason: "expected a list of attachment objects" };
      }
      if (isOne(value)) return { ok: true, coerced: value as FieldValue };
      return { ok: false, reason: "expected attachment object" };
    }
    case "relation": {
      const cfg = field.config;
      if (cfg.type !== "relation") return { ok: false, reason: "config/type mismatch" };
      // Special relation fields (bucket, workspace, project) store a single entity ID
      const targetType = (cfg as Record<string, unknown>)["targetType"] as string | undefined;
      if (targetType) {
        if (typeof value !== "string") return { ok: false, reason: "expected entity id" };
        return { ok: true, coerced: value };
      }
      if (cfg.cardinality === "many_to_many") {
        // Many-to-many links are stored in BaseRecordLink, not in the record values
        // Accept any value (no inline value needed); coerce to null
        return { ok: true, coerced: null };
      }
      if (cfg.cardinality === "single") {
        if (typeof value !== "string")
          return { ok: false, reason: "expected target record id" };
        return { ok: true, coerced: value };
      }
      if (!Array.isArray(value) || !value.every((v) => typeof v === "string"))
        return { ok: false, reason: "expected string[] of target record ids" };
      return { ok: true, coerced: value as string[] };
    }
    case "checklist": {
      if (!Array.isArray(value))
        return { ok: false, reason: "expected array of {text, checked}" };
      if (value.length > 100)
        return { ok: false, reason: "checklist exceeds 100 items" };
      for (let i = 0; i < value.length; i++) {
        const item = value[i];
        if (
          typeof item !== "object" ||
          item === null ||
          typeof (item as { text?: unknown }).text !== "string" ||
          typeof (item as { checked?: unknown }).checked !== "boolean"
        )
          return { ok: false, reason: `checklist[${i}]: expected {text: string, checked: boolean}` };
        if (((item as { text: string }).text).length > 500)
          return { ok: false, reason: `checklist[${i}]: text exceeds 500 chars` };
      }
      return { ok: true, coerced: value as FieldValue };
    }
    case "url": {
      if (typeof value !== "string") return { ok: false, reason: "expected string" };
      if (value.length > 2000) return { ok: false, reason: "url exceeds 2000 chars" };
      try {
        const parsed = new URL(value);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
          return { ok: false, reason: "url must use http or https protocol" };
      } catch {
        return { ok: false, reason: "invalid url format" };
      }
      return { ok: true, coerced: value };
    }
    case "email": {
      if (typeof value !== "string") return { ok: false, reason: "expected string" };
      if (value.length > 320) return { ok: false, reason: "email exceeds 320 chars" };
      // Simple email validation: must have @ with text on both sides
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(value))
        return { ok: false, reason: "invalid email format" };
      return { ok: true, coerced: value };
    }
    case "formula": {
      // Formula fields are computed client-side and not persisted. Reject any
      // attempt to write a value directly — the caller should strip these
      // before mutation, but we double-check at the validator.
      return { ok: false, reason: "formula fields are read-only (computed client-side)" };
    }
  }
}

const OPTION_COLORS = ["#7C6FF7", "#34D399", "#FBBF24", "#F87171", "#60A5FA", "#FB923C"];

/**
 * A column as the table screens need it. Forms and page templates stored columns without
 * the type in the settings, with the choices as plain texts, a choice of several as
 * `select` and a tick box as `boolean`.
 */
export function columnShape(type: string, config: unknown): { type: FieldType; config: FieldTypeConfig } {
  const stored = (config ?? {}) as Record<string, unknown>;
  const { multiple, ...rest } = stored;
  const known = type === "boolean" ? "checkbox" : type === "select" && multiple === true ? "multi_select" : type;
  if (known !== "select" && known !== "multi_select") {
    return { type: known as FieldType, config: { ...rest, type: known } as FieldTypeConfig };
  }
  const options = (Array.isArray(rest.options) ? rest.options : []).map((option: unknown, i) =>
    typeof option === "string" ? { id: option, label: option, color: OPTION_COLORS[i % OPTION_COLORS.length]! } : option,
  );
  return { type: known, config: { ...rest, type: known, options } as FieldTypeConfig };
}

export function fieldFromDb(row: {
  id: string;
  tableId: string;
  name: string;
  type: string;
  config: unknown;
  position: number;
  isPrimary: boolean;
  isSystem?: boolean;
  deletedAt: Date | null;
}): BaseField {
  return {
    id: row.id,
    tableId: row.tableId,
    name: row.name,
    ...columnShape(row.type, row.config),
    position: row.position,
    isPrimary: row.isPrimary,
    ...(row.isSystem ? { isSystem: true } : {}),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

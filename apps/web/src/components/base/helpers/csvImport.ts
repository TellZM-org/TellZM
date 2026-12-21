// 058 US 9 — CSV import: parse text, type-coerce per field, build ops list.
import Papa from "papaparse";
import type { BaseField, FieldValue } from "@axon/shared-types";
import { selectOptions } from "@axon/shared-types";

export const MAX_IMPORT_ROWS = 10_000;

export type ParsedCsv = {
  headers: string[];
  rows: Record<string, string>[];
};

export function parseCsv(text: string): ParsedCsv {
  const parsed = Papa.parse<Record<string, string>>(text.trim(), {
    header: true,
    skipEmptyLines: true,
  });
  const headers = parsed.meta.fields ?? [];
  const rows = (parsed.data ?? []).filter((r) => Object.keys(r).length > 0);
  return { headers, rows };
}

export function guessFieldType(values: string[]): "number" | "date" | "text" {
  const samples = values.filter((v) => v && v.trim() !== "").slice(0, 50);
  if (samples.length === 0) return "text";
  if (samples.every((v) => !Number.isNaN(Number(v)))) return "number";
  if (samples.every((v) => !Number.isNaN(new Date(v).getTime()))) return "date";
  return "text";
}

export type ImportRowResult = {
  rowIndex: number;
  values: Record<string, FieldValue>;
  errors: Array<{ fieldId: string; reason: string }>;
};

/**
 * Per-relation-field setting controlling how CSV values resolve to target
 * record IDs. `matchBy: "id"` treats the cell as a record id (default).
 * Otherwise `matchBy` is a fieldId on the target table; the resolver looks
 * up records whose value at that field matches the CSV cell (case-insensitive
 * for strings).
 */
export type RelationMatchSetting = {
  matchBy: "id" | string;
  /** value (lowercased if string) → target record id. Built by the caller from
   *  the target table's live records. */
  index: Map<string, string>;
};

/** Coerce a single CSV row into a Record<fieldId, FieldValue> per Decision 8. */
export function coerceRow(
  row: Record<string, string>,
  mapping: Record<string, string>, // header → fieldId
  fields: BaseField[],
  rowIndex: number,
  options: {
    autoCreateSelectOptions?: boolean;
    relationSettings?: Record<string, RelationMatchSetting>;
  } = {},
): ImportRowResult {
  const out: Record<string, FieldValue> = {};
  const errors: ImportRowResult["errors"] = [];
  const fieldById = new Map(fields.map((f) => [f.id, f]));

  for (const [header, raw] of Object.entries(row)) {
    const fieldId = mapping[header];
    if (!fieldId) continue;
    const field = fieldById.get(fieldId);
    if (!field) continue;
    if (raw === "" || raw === undefined) continue;
    try {
      out[fieldId] = coerceValue(raw, field, options);
    } catch (e) {
      errors.push({ fieldId, reason: e instanceof Error ? e.message : "Coerce failed" });
    }
  }
  return { rowIndex, values: out, errors };
}

function coerceValue(
  raw: string,
  field: BaseField,
  options: {
    autoCreateSelectOptions?: boolean;
    relationSettings?: Record<string, RelationMatchSetting>;
  },
): FieldValue {
  const v = raw.trim();
  switch (field.type) {
    case "text":
    case "long_text":
    case "rich_text":
    case "url":
    case "email":
      return v;
    case "number": {
      const n = Number(v);
      if (Number.isNaN(n)) throw new Error(`"${v}" is not a number`);
      return n;
    }
    case "date":
    case "datetime": {
      const d = new Date(v);
      if (Number.isNaN(d.getTime())) throw new Error(`"${v}" is not a valid date`);
      return d.toISOString();
    }
    case "checkbox": {
      const low = v.toLowerCase();
      if (["true", "yes", "1", "on"].includes(low)) return true;
      if (["false", "no", "0", "off", ""].includes(low)) return false;
      throw new Error(`"${v}" is not yes/no/true/false`);
    }
    case "select": {
      const opts = selectOptions(field);
      const match = opts.find((o) => o.id === v || o.label === v);
      if (match) return match.id;
      if (options.autoCreateSelectOptions) return v; // server creates the option on commit
      throw new Error(`"${v}" doesn't match any option for ${field.name}`);
    }
    case "multi_select": {
      const opts = selectOptions(field);
      const parts = v.split(/[;,]/).map((p) => p.trim()).filter(Boolean);
      const out: string[] = [];
      for (const p of parts) {
        const m = opts.find((o) => o.id === p || o.label === p);
        if (m) out.push(m.id);
        else if (options.autoCreateSelectOptions) out.push(p);
        else throw new Error(`"${p}" doesn't match any option for ${field.name}`);
      }
      return out;
    }
    case "user":
      // Text-only import for v2 — server resolves IDs from the text.
      return v;
    case "relation": {
      const cfg = field.config as { type: "relation"; cardinality?: "single" | "multi" | "many_to_many" };
      const cardinality = cfg.cardinality ?? "single";
      const setting = options.relationSettings?.[field.id];
      const resolveOne = (token: string): string => {
        if (!setting || setting.matchBy === "id") return token;
        const key = token.toLowerCase();
        const id = setting.index.get(key);
        if (!id) throw new Error(`"${token}" not found in linked table`);
        return id;
      };
      if (cardinality === "single") return resolveOne(v);
      // multi / many_to_many — split on ; or , and resolve each token.
      const parts = v.split(/[;,]/).map((p) => p.trim()).filter(Boolean);
      return parts.map(resolveOne);
    }
    case "attachment":
    case "checklist":
      throw new Error(`${field.type} import not supported in v2`);
    default:
      return v as unknown as FieldValue;
  }
}

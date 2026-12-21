/**
 * Master-record name template renderer.
 *
 * Used by the form-process engine to turn a Mustache-style template like
 *   "{{activity_name}} — {{department}}"
 * into a concrete string written to the master record's primary (Name) field
 * when an instance is triggered.
 *
 * Reference syntax (intentionally tiny — not a full Mustache impl):
 *   {{key}}                — top-level value from the trigger submission
 *   {{key.subKey}}         — dotted path into a nested object value
 * Whitespace inside braces is tolerated:  {{ key }}  is the same as  {{key}}.
 *
 * Missing values render as empty string. Two consecutive separators created by
 * empty values are collapsed (e.g. "Foo —  — Bar" becomes "Foo — Bar") so that
 * a partly-filled trigger form doesn't produce ragged names.
 */

const REF_PATTERN = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g;

/**
 * Pull every distinct `{{key}}` reference out of a name template, in document order.
 * Used by publish-time validation to verify each key exists on the trigger form.
 */
export function extractFieldRefs(template: string | null | undefined): string[] {
  if (!template) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  let m: RegExpExecArray | null;
  REF_PATTERN.lastIndex = 0;
  while ((m = REF_PATTERN.exec(template)) !== null) {
    const ref = m[1]!;
    if (!seen.has(ref)) {
      seen.add(ref);
      out.push(ref);
    }
  }
  return out;
}

/** Resolve `key` or `key.sub.path` against a values map. Undefined when absent. */
function resolveDotted(path: string, values: Record<string, unknown>): unknown {
  const parts = path.split(".");
  let cur: unknown = values;
  for (const part of parts) {
    if (cur === null || cur === undefined) return undefined;
    if (typeof cur !== "object") return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

/** Best-effort scalar render. Arrays join with comma, objects JSON-stringify. */
export function stringify(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) return value.map(v => stringify(v)).filter(Boolean).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

/**
 * Render a name template against trigger values.
 * Returns null when the template is empty/missing so callers can fall back to
 * the auto-generated default cleanly.
 */
export function renderNameTemplate(
  template: string | null | undefined,
  values: Record<string, unknown>,
): string | null {
  if (!template || !template.trim()) return null;

  const rendered = template.replace(REF_PATTERN, (_match, ref: string) => {
    return stringify(resolveDotted(ref, values));
  });

  // Collapse "<sep>  <sep>" patterns left by empty substitutions so a half-empty
  // trigger doesn't yield "Foo —  — Bar". Heuristic: trim, then squeeze runs of
  // whitespace + common separator chars.
  const collapsed = rendered
    .replace(/\s*([—–\-|/:,;])\s*([—–\-|/:,;])+\s*/g, " $1 ")
    .replace(/^\s*[—–\-|/:,;]\s*/, "")
    .replace(/\s*[—–\-|/:,;]\s*$/, "")
    .replace(/\s{2,}/g, " ")
    .trim();

  return collapsed.length > 0 ? collapsed : null;
}

/**
 * Suggest a default name template by joining the trigger form's text-ish fields
 * with em-dash separators, capped at 3 fields to keep names readable.
 *
 * Surfaced through MCP so authors who don't want to design a template themselves
 * still get readable master-record names instead of opaque IDs.
 */
export function suggestDefaultNameTemplate(
  triggerFormFields: { key: string; type: string }[],
): string | null {
  const TEXT_LIKE = new Set(["text", "textarea", "email", "url", "phone"]);
  const picks = triggerFormFields.filter(f => TEXT_LIKE.has(f.type)).slice(0, 3);
  if (picks.length === 0) return null;
  return picks.map(f => `{{${f.key}}}`).join(" — ");
}

// ─── Structured nameParts (feature: per-template instance-naming) ───────
//
// Newer, structured alternative to the Mustache-style `nameTemplate` string.
// Takes precedence over `nameTemplate` when set with a non-empty `parts[]`.
// See packages/shared-types/src/form-process.ts → NameTemplateConfig for the
// shape rationale. The engine rebuilds NameRenderContext at trigger time, then
// again on each subsequent event that could populate one of the configured
// sources (stage form submit, checklist item update), and re-renders the
// master record's primary field when the result changes.

import type { NamePart, NameTemplateConfig } from "@axon/shared-types";

export type NameRenderContext = {
  /** Trigger form submission values (same shape `renderNameTemplate` sees). */
  trigger: Record<string, unknown>;
  /**
   * Stage-form submission values keyed by node ref (stageId). A stage that
   * hasn't been submitted yet is simply absent from the map; its refs render
   * as empty and drop out of the join.
   */
  stages: Record<string, Record<string, unknown>>;
  /** The project spawned by this instance, or null if the engine hasn't spawned one yet. */
  project: { name?: string; slug?: string } | null;
  /** Checklist item values keyed by itemKey. Same drop-empty semantics as stages. */
  checklist: Record<string, unknown>;
};

/**
 * Render a structured naming config against the available context.
 *
 * - Returns null when the config is null/undefined OR has an empty parts[] AND
 *   prependTemplateName is false. Callers fall back to the legacy nameTemplate
 *   path (or to the auto-generated default) on null.
 * - Returns the template name alone when prependTemplateName=true and parts is
 *   empty/all-unresolved — gives every instance at least a useful identifier.
 * - Empty parts (resolved to "") are dropped from the join so a half-filled
 *   context produces "Foo — Bar" instead of "Foo —  — Bar".
 * - Idempotent: re-rendering with the same ctx returns the same string.
 */
export function renderNameParts(
  config: NameTemplateConfig | null | undefined,
  templateName: string,
  ctx: NameRenderContext,
): string | null {
  if (!config) return null;
  const parts = Array.isArray(config.parts) ? config.parts : [];
  if (parts.length === 0) {
    return config.prependTemplateName ? templateName : null;
  }
  const sep = (typeof config.separator === "string" && config.separator.length > 0) ? config.separator : " — ";
  const resolved: string[] = [];
  if (config.prependTemplateName) {
    const t = (templateName ?? "").trim();
    if (t.length > 0) resolved.push(t);
  }
  for (const p of parts) {
    let val: unknown;
    if (p.source === "trigger") {
      val = ctx.trigger?.[p.fieldKey];
    } else if (p.source === "stage") {
      val = ctx.stages?.[p.stageId]?.[p.fieldKey];
    } else if (p.source === "project") {
      val = ctx.project?.[p.field];
    } else if (p.source === "checklist") {
      val = ctx.checklist?.[p.itemKey];
    }
    const s = stringify(val).trim();
    if (s.length > 0) resolved.push(s);
  }
  if (resolved.length === 0) return null;
  return resolved.join(sep);
}

/**
 * Pull every NamePart out of a config. Used by publish-time validation to
 * verify each ref points at an actual trigger/stage field, a known checklist
 * key, or a valid project field name. Returns [] when config is empty.
 */
export function extractNamePartsRefs(config: NameTemplateConfig | null | undefined): NamePart[] {
  if (!config || !Array.isArray(config.parts)) return [];
  return config.parts;
}

// Feature 074 — derive platform data reads from a Jinja template at save time.
//
// Authors declare lookups via Nunjucks comments (stripped before render by the
// engine worker, which never sees them):
//
//   {# axon:data [{"alias":"orders","tableId":"clxxx","limit":50}] #}
//   {# axon:data alias=orders tableId=clxxx limit=50 #}

import {
  FormulaDataDependencySchema,
  type FormulaDataDependency,
} from "@axon/shared-types";

const DATA_COMMENT_JSON = /\{#\s*axon:data\s+([\s\S]*?)\s*#\}/gi;
const DATA_COMMENT_ATTRS =
  /\{#\s*axon:data\s+alias=([^\s]+)\s+tableId=([^\s}]+)(?:\s+limit=(\d+))?\s*#\}/gi;

/** Parse declared data dependencies embedded in the template source. */
export function deriveDataDependenciesFromTemplate(template: string): FormulaDataDependency[] {
  const deps: FormulaDataDependency[] = [];
  const seen = new Set<string>();

  for (const match of template.matchAll(DATA_COMMENT_JSON)) {
    const raw = match[1]?.trim();
    if (!raw || raw.startsWith("alias=")) continue;
    try {
      const parsed: unknown = JSON.parse(raw);
      const arr = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of arr) {
        const result = FormulaDataDependencySchema.safeParse(item);
        if (result.success && !seen.has(result.data.alias)) {
          seen.add(result.data.alias);
          deps.push(result.data);
        }
      }
    } catch {
      // Malformed JSON in a comment is ignored — author sees empty data at run time.
    }
  }

  for (const match of template.matchAll(DATA_COMMENT_ATTRS)) {
    const alias = match[1];
    const tableId = match[2];
    const limitRaw = match[3];
    if (!alias || !tableId || seen.has(alias)) continue;
    const dep = {
      alias,
      tableId,
      ...(limitRaw ? { limit: Number.parseInt(limitRaw, 10) } : {}),
    };
    const result = FormulaDataDependencySchema.safeParse(dep);
    if (result.success) {
      seen.add(alias);
      deps.push(result.data);
    }
  }

  return deps.slice(0, 10);
}

/** True when the template declares at least one platform data lookup. */
export function deriveReadsPlatformData(template: string): boolean {
  return deriveDataDependenciesFromTemplate(template).length > 0;
}

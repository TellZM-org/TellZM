import { z } from "zod";

// Nesting limit for trigger and action configs (spec 080, delta 03a point 6).
//
// A config is free-form JSON, so a hostile one can nest arbitrarily deep. The
// check below walks the value with an explicit stack, so it cannot overflow the
// call stack whatever the depth. It runs inside the config's own Zod check, so a
// config that is too deep is reported as one normal issue.
//
// Why this bounds `canonicalDefinitionForHash`: the hash serializer recurses, but
// every config it sees is at most MAX_CONFIG_DEPTH levels deep (this file), the
// step tree at most MAX_BRANCH_DEPTH branch levels (steps.ts, checked before Zod),
// and each condition group at most MAX_GROUP_DEPTH levels (conditions.ts).

export const MAX_CONFIG_DEPTH = 20;

/**
 * Whether a JSON-like value nests more than `limit` containers deep. A flat object
 * is depth 1. Scalars never count. Iterative: the stack lives on the heap.
 */
export function nestingExceeds(value: unknown, limit: number): boolean {
  const pending: { node: unknown; depth: number }[] = [{ node: value, depth: 1 }];
  for (let item = pending.pop(); item !== undefined; item = pending.pop()) {
    const { node, depth } = item;
    if (typeof node !== "object" || node === null) continue;
    if (depth > limit) return true;
    const children: unknown[] = Array.isArray(node) ? node : Object.values(node);
    for (const child of children) pending.push({ node: child, depth: depth + 1 });
  }
  return false;
}

/** A trigger or action config: a record of values, nested at most MAX_CONFIG_DEPTH levels deep. */
export const ConfigRecordSchema = z.record(z.string(), z.unknown()).superRefine((config, ctx) => {
  if (nestingExceeds(config, MAX_CONFIG_DEPTH)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `a config may nest at most ${MAX_CONFIG_DEPTH} levels deep`,
    });
  }
});

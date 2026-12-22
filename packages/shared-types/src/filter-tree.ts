import { z } from "zod";

// Generic AND/OR filter tree used by trigger subscriptions (and anything else
// that needs to describe "which payloads do I want"). Distinct from the
// Data Table `FilterTree` in base.ts (which is flat AND-of-leaves with
// fieldId references); this one supports nested OR groups and uses JSON-path
// field references so it can target arbitrary nested event payloads.
//
// See `apps/api/src/lib/filter-tree-eval.ts` for the canonical evaluator.

export type ComparisonOp =
  | "="
  | "!="
  | ">"
  | "<"
  | ">="
  | "<="
  | "in"
  | "contains";

export type TriggerFilterCondition = {
  field: string;          // dotted JSON path, e.g. "projectId" or "assignee.id"
  op: ComparisonOp;
  value: unknown;
};

export type TriggerFilterGroup = {
  combinator: "AND" | "OR";
  conditions: TriggerFilterTree[];
};

export type TriggerFilterTree = TriggerFilterGroup | TriggerFilterCondition;

// ─── Zod schemas ──────────────────────────────────────────────────────

const ComparisonOpSchema = z.enum([
  "=", "!=", ">", "<", ">=", "<=", "in", "contains",
]);

const TriggerFilterConditionSchema = z.object({
  field: z.string().min(1).max(200),
  op: ComparisonOpSchema,
  value: z.unknown().optional(),
});

// Recursive shape — Zod's type inference can't follow z.lazy cleanly so we
// fall through `any` once. The runtime guard `validateTriggerFilterShape`
// re-checks structural invariants at the boundary.
export const TriggerFilterTreeSchema: z.ZodType<TriggerFilterTree> = z.lazy(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (): any =>
    z.union([
      z.object({
        combinator: z.enum(["AND", "OR"]),
        conditions: z.array(TriggerFilterTreeSchema).min(1).max(50),
      }),
      TriggerFilterConditionSchema,
    ]),
);

// Per-spec safety caps: depth ≤ 5, total condition count ≤ 50.
export const TRIGGER_FILTER_MAX_DEPTH = 5;
export const TRIGGER_FILTER_MAX_CONDITIONS = 50;

export function validateTriggerFilterShape(
  tree: TriggerFilterTree,
  depth = 0,
  counter = { count: 0 },
): { ok: true } | { ok: false; reason: string } {
  if (depth > TRIGGER_FILTER_MAX_DEPTH) {
    return { ok: false, reason: `Filter tree depth exceeds ${TRIGGER_FILTER_MAX_DEPTH}` };
  }
  if ("combinator" in tree) {
    for (const child of tree.conditions) {
      const r = validateTriggerFilterShape(child, depth + 1, counter);
      if (!r.ok) return r;
    }
    return { ok: true };
  }
  counter.count += 1;
  if (counter.count > TRIGGER_FILTER_MAX_CONDITIONS) {
    return { ok: false, reason: `Filter tree exceeds ${TRIGGER_FILTER_MAX_CONDITIONS} conditions` };
  }
  return { ok: true };
}

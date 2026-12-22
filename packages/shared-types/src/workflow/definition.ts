import { z } from "zod";
import { ConditionGroupSchema } from "./conditions.js";
import { ConfigRecordSchema } from "./config-depth.js";
import { StepListSchema } from "./steps.js";
import { TRIGGER_TYPES } from "./triggers/keys.js";

// The save shape of a workflow's definition (spec 080, contracts/api.md, R2, R3).
//
// `PUT /workflows/:id/definition` takes a `WorkflowDefinitionSave`. The schemas
// here check each rule's shape; the trigger's config is checked against the
// trigger's own schema, and each action's config against its action schema, by
// the catalogue (the save check). `canonicalDefinitionForHash` gives the string
// the API hashes (SHA-256) to tell which version ran.
//
// The save types are `z.infer` of the schemas, so a type and its schema cannot
// drift apart. The one recursive type, `Step`, is declared in steps.ts with a
// compile-time check against its schema.

export const MAX_RULES_PER_WORKFLOW = 25;
export const MAX_WORKFLOW_NAME = 200;
export const MAX_WORKFLOW_DESCRIPTION = 2000;
/** The canvas positions a rule may hold: one per step, plus the trigger. */
export const MAX_LAYOUT_KEYS = 300;

export const LayoutSchema = z
  .record(
    z.string(),
    z.object({
      x: z.number().finite(),
      y: z.number().finite(),
    }),
  )
  .refine((layout) => Object.keys(layout).length <= MAX_LAYOUT_KEYS, {
    message: `a layout holds at most ${MAX_LAYOUT_KEYS} positions`,
  });

/** Canvas positions, keyed by step id or "trigger". Not part of the hash. */
export type Layout = z.infer<typeof LayoutSchema>;

// The config's depth is capped by ConfigRecordSchema (config-depth.ts), an issue
// reported before the hash is ever computed.
export const RuleTriggerSchema = z.object({
  type: z.enum(TRIGGER_TYPES),
  config: ConfigRecordSchema,
});

export type RuleTrigger = z.infer<typeof RuleTriggerSchema>;

export const RuleInputSchema = z.object({
  id: z.string().min(1).max(64).optional(),
  trigger: RuleTriggerSchema,
  conditions: ConditionGroupSchema,
  steps: StepListSchema,
  layout: LayoutSchema,
  isActive: z.boolean(),
  runOnWorkflowChanges: z.boolean(),
});

export type RuleInput = z.infer<typeof RuleInputSchema>;

export const WorkflowDefinitionSaveSchema = z.object({
  version: z.number().int().min(0),
  name: z.string().trim().min(1).max(MAX_WORKFLOW_NAME),
  description: z.string().max(MAX_WORKFLOW_DESCRIPTION).optional(),
  projectId: z.string().min(1).max(64).nullable().optional(),
  rules: z.array(RuleInputSchema).max(MAX_RULES_PER_WORKFLOW),
});

export type WorkflowDefinitionSave = z.infer<typeof WorkflowDefinitionSaveSchema>;

export type HashableDefinition = {
  projectId: string | null | undefined;
  ownerId: string;
  rules: readonly RuleInput[];
};

/**
 * The text a definition hashes to: the project, the owner, and each rule's
 * trigger, conditions, steps, `isActive` and `runOnWorkflowChanges`, in array
 * order. Object keys are sorted at every level.
 *
 * Left out on purpose:
 * - layout, and the workflow's name and description, so moving a box on the
 *   canvas or renaming a workflow does not make a new version;
 * - rule ids. They are not part of what runs. A run carries its own `ruleId`, so
 *   a rule that keeps its content but gets a new id runs the same version.
 *
 * The input is parsed JSON, so NaN, Infinity, Date and undefined-valued keys
 * cannot reach this function. Undefined array items are written as null, as
 * JSON.stringify would.
 *
 * Keys are written by hand rather than through JSON.stringify's replacer, so a
 * key named `__proto__` from user input stays an ordinary key.
 */
export function canonicalDefinitionForHash(definition: HashableDefinition): string {
  const rules = definition.rules.map((rule) => ({
    trigger: rule.trigger,
    conditions: rule.conditions,
    steps: rule.steps,
    isActive: rule.isActive,
    runOnWorkflowChanges: rule.runOnWorkflowChanges,
  }));
  return serializeCanonical({
    projectId: definition.projectId ?? null,
    ownerId: definition.ownerId,
    rules,
  });
}

// Recursive on purpose, and safe only because its input is capped before it gets here:
// configs are at most 20 levels deep (ConfigRecordSchema), the step tree at most 5
// branch levels (StepListSchema), and condition groups at most 3 levels (conditions.ts).
// A caller that hashes input it did not parse with RuleInputSchema must not rely on
// this; it would need an iterative serializer first.
function serializeCanonical(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((item: unknown) => (item === undefined ? "null" : serializeCanonical(item))).join(",")}]`;
  }
  const record: Record<string, unknown> = Object.fromEntries(Object.entries(value));
  const members: string[] = [];
  for (const key of Object.keys(record).sort()) {
    const member = record[key];
    if (member === undefined) continue;
    members.push(`${JSON.stringify(key)}:${serializeCanonical(member)}`);
  }
  return `{${members.join(",")}}`;
}

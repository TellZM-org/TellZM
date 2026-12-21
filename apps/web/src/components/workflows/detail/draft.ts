import { workflowV2 } from "@axon/shared-types";
import type { EditableRuleView, RuleView, WorkflowDetailView } from "../../../hooks/useWorkflow";
import { ruleKeyOf, type CanvasModel, type ConditionGroup, type RuleInput, type Selection, type Step } from "../canvas/model";
import { conditionsNodeId, stepNodeId, triggerNodeId, type CanvasProblems } from "../canvas/serialize";

// The pure side of the workflow detail page (spec 080, T052): the saved workflow as a canvas
// model, where a save's refusal lands on the canvas, and how the draft follows the server's
// answers. The page holds the state; these functions only compute from it.

/** Unsaved edits. `baseVersion` is the version the edits were made from; a save sends it. */
export type Draft = {
  baseVersion: number;
  name: string;
  description: string;
  model: CanvasModel;
};

/**
 * The canvas model of a saved workflow. A rule saved before the rebuild has no trigger or
 * steps to draw, so it is left out here and listed read-only by the page instead.
 */
export function modelOf(detail: WorkflowDetailView): CanvasModel {
  const rules: RuleInput[] = [];
  for (const rule of detail.rules) {
    if (!rule.needsConversion) rules.push(ruleInputOf(rule));
  }
  return { rules };
}

/** The part of a rule the save takes. The server's status fields are left out on purpose. */
export function ruleInputOf(rule: EditableRuleView): RuleInput {
  return {
    id: rule.id,
    trigger: rule.trigger,
    conditions: rule.conditions,
    steps: rule.steps,
    layout: rule.layout,
    isActive: rule.isActive,
    runOnWorkflowChanges: rule.runOnWorkflowChanges,
  };
}

// ─── Refusals ────────────────────────────────────────────────────────

/** The `details` of a 400 refusal: which rule, step and field the server refused. */
export type SaveRefusal = {
  ruleIndex: number | null;
  stepId: string | null;
  field: string | null;
  problem: string | null;
};

/** Reads a refusal's details. Anything missing or unrecognised comes back as null. */
export function parseRefusal(details: unknown): SaveRefusal {
  const record = typeof details === "object" && details !== null ? details : null;
  const ruleIndex = record !== null && "ruleIndex" in record ? record.ruleIndex : null;
  const stepId = record !== null && "stepId" in record ? record.stepId : null;
  const field = record !== null && "field" in record ? record.field : null;
  const problem = record !== null && "problem" in record ? record.problem : null;
  return {
    ruleIndex: typeof ruleIndex === "number" ? ruleIndex : null,
    stepId: typeof stepId === "string" ? stepId : null,
    field: typeof field === "string" ? field : null,
    problem: typeof problem === "string" ? problem : null,
  };
}

/**
 * Rule-level fields the server reports that belong to no node of the canvas: the rule's own id
 * (a clash with another rule), the steps as a whole, and the rule as a whole.
 */
const NO_NODE_FIELDS: ReadonlySet<string> = new Set(["id", "steps", "rule", "definition"]);

type Route = { kind: "trigger" } | { kind: "conditions" } | { kind: "step"; stepId: string };

/**
 * Where a refusal lands, by the server's `field` (definition.service.ts):
 * - with a `stepId`: that step. Its `field` is a config key, `type`, `fieldId`, or, for a
 *   branch, a condition field path.
 * - without one: `trigger` or `trigger.*` (the trigger's own config), or a key the trigger
 *   configures (a page id for a page trigger), goes to the trigger. `conditions` or `conditions.*`
 *   goes to the conditions. A dotted path (`task.status`) or an empty field is a condition's field.
 *   Any other rule-level key (`isActive`, `name`) is the rule's own header, which is the trigger
 *   node. Anything in NO_NODE_FIELDS names no node.
 */
function routeOf(refusal: SaveRefusal, rule: RuleInput): Route | null {
  if (refusal.stepId !== null) return { kind: "step", stepId: refusal.stepId };
  const field = refusal.field ?? "";
  if (field === "trigger" || field.startsWith("trigger.")) return { kind: "trigger" };
  if (field === "conditions" || field.startsWith("conditions.")) return { kind: "conditions" };
  if (NO_NODE_FIELDS.has(field)) return null;
  const configKeys = workflowV2.TRIGGERS[rule.trigger.type].configFields.map((descriptor) => descriptor.key);
  if (configKeys.includes(field)) return { kind: "trigger" };
  if (field === "" || field.includes(".")) return { kind: "conditions" };
  return { kind: "trigger" };
}

export type RefusalMapping = {
  /** Problems keyed as the canvas reads them: `<nodeId>#<field>`, or `<nodeId>` without a field. */
  problems: CanvasProblems;
  /** The step, conditions or trigger the refusal names. Null when it names no node of the model. */
  target: Selection | null;
};

const NOTHING: RefusalMapping = { problems: {}, target: null };

/** Puts a refusal on the canvas, on the node `routeOf` names. */
export function mapRefusal(refusal: SaveRefusal, model: CanvasModel): RefusalMapping {
  if (refusal.ruleIndex === null) return NOTHING;
  const rule = model.rules[refusal.ruleIndex];
  if (rule === undefined) return NOTHING;
  const ruleKey = ruleKeyOf(rule, refusal.ruleIndex);
  const route = routeOf(refusal, rule);
  if (route === null) return NOTHING;

  let nodeId: string;
  let target: Selection;
  if (route.kind === "step") {
    nodeId = stepNodeId(ruleKey, route.stepId);
    target = { kind: "step", ruleKey, stepId: route.stepId };
  } else if (route.kind === "conditions") {
    nodeId = conditionsNodeId(ruleKey);
    target = { kind: "conditions", ruleKey };
  } else {
    nodeId = triggerNodeId(ruleKey);
    target = { kind: "trigger", ruleKey };
  }

  const key = refusal.field !== null ? `${nodeId}#${refusal.field}` : nodeId;
  return { problems: { [key]: refusal.problem ?? "The server refused this value." }, target };
}

/** The workflow has a rule saved before the rebuild, so a save is refused until it is converted. */
export function hasRulesNeedingConversion(detail: WorkflowDetailView): boolean {
  return detail.rules.some((rule) => rule.needsConversion);
}

// ─── Rule ids the server kept or gave ────────────────────────────────

/**
 * Old client id → the id the server saved the rule under, matched by position: a save stores the
 * rules in the order it was sent, and answers them in that order. Only the ids that changed appear.
 */
export function renamesOf(sent: readonly RuleInput[], saved: readonly RuleView[]): Map<string, string> {
  const renames = new Map<string, string>();
  sent.forEach((rule, index) => {
    const answer = saved[index];
    if (rule.id === undefined || answer === undefined || answer.needsConversion) return;
    if (answer.id !== rule.id) renames.set(rule.id, answer.id);
  });
  return renames;
}

export function renameRules(model: CanvasModel, renames: ReadonlyMap<string, string>): CanvasModel {
  if (renames.size === 0) return model;
  return {
    rules: model.rules.map((rule) => {
      const id = rule.id === undefined ? undefined : renames.get(rule.id);
      return id === undefined ? rule : { ...rule, id };
    }),
  };
}

export function renameSelection(selection: Selection | null, renames: ReadonlyMap<string, string>): Selection | null {
  if (selection === null) return null;
  const ruleKey = renames.get(selection.ruleKey) ?? selection.ruleKey;
  return ruleKey === selection.ruleKey ? selection : { ...selection, ruleKey };
}

// ─── The draft and the server's own changes ──────────────────────────

/** A rule's on/off switch, applied to the draft's copy of it. */
export function withRuleActive(model: CanvasModel, ruleId: string, isActive: boolean): CanvasModel {
  return {
    rules: model.rules.map((rule) => (rule.id === ruleId && rule.isActive !== isActive ? { ...rule, isActive } : rule)),
  };
}

/**
 * The draft after the person's own change (a switch they made) answered with `version`. When the
 * version moved by exactly that one change, nobody else changed the workflow meanwhile: the draft
 * takes the change and its new base. Otherwise the draft is returned as it was, and the page
 * shows that the workflow changed elsewhere.
 */
export function rebaseDraft(draft: Draft, version: number, apply: (model: CanvasModel) => CanvasModel): Draft {
  if (version !== draft.baseVersion + 1) return draft;
  return { ...draft, baseVersion: version, model: apply(draft.model) };
}

// ─── Conditions that no longer fit a trigger ─────────────────────────

/** Whether a descriptor path covers a field: exact, or `prefix.*` for anything under the prefix (as the server reads it). */
function coveredBy(path: string, field: string): boolean {
  if (path.endsWith(".*")) {
    const prefix = path.slice(0, -1);
    return field.startsWith(prefix) && field.length > prefix.length;
  }
  return path === field;
}

/**
 * The conditions of a rule that the trigger it now has does not offer, in the rule's own group and
 * in every branch step's group (at any depth), and the rule without them. `removed` is 0 when every
 * condition still fits, so there is nothing to ask about.
 */
export function conditionsNotFitting(rule: RuleInput): { removed: number; cleaned: RuleInput } {
  const offered = workflowV2.TRIGGERS[rule.trigger.type].conditionFields(rule.trigger.config).map((field) => field.path);
  const prune = (group: ConditionGroup): { removed: number; group: ConditionGroup } => {
    let removed = 0;
    const items: ConditionGroup["items"] = [];
    for (const item of group.items) {
      if ("op" in item) {
        if (offered.some((path) => coveredBy(path, item.field))) items.push(item);
        else removed += 1;
      } else {
        const inner = prune(item);
        removed += inner.removed;
        items.push(inner.group);
      }
    }
    return { removed, group: { ...group, items } };
  };
  const pruneSteps = (steps: Step[]): { removed: number; steps: Step[] } => {
    let removed = 0;
    const pruned = steps.map((step): Step => {
      if (step.kind !== "branch") return step;
      const own = prune(step.conditions);
      const thenArm = pruneSteps(step.then);
      const elseArm = pruneSteps(step.else);
      removed += own.removed + thenArm.removed + elseArm.removed;
      return { ...step, conditions: own.group, then: thenArm.steps, else: elseArm.steps };
    });
    return { removed, steps: pruned };
  };
  const ruleConditions = prune(rule.conditions);
  const ruleSteps = pruneSteps(rule.steps);
  return {
    removed: ruleConditions.removed + ruleSteps.removed,
    cleaned: { ...rule, conditions: ruleConditions.group, steps: ruleSteps.steps },
  };
}

/** The rules whose trigger type the canvas changed, by the rule's id. */
export function triggerChanges(before: CanvasModel, after: CanvasModel): { ruleId: string; rule: RuleInput }[] {
  const changes: { ruleId: string; rule: RuleInput }[] = [];
  for (const rule of after.rules) {
    if (rule.id === undefined) continue;
    const previous = before.rules.find((candidate) => candidate.id === rule.id);
    if (previous !== undefined && previous.trigger.type !== rule.trigger.type) changes.push({ ruleId: rule.id, rule });
  }
  return changes;
}

/** The model with one rule replaced, by its id. */
export function replaceRule(model: CanvasModel, ruleId: string, next: RuleInput): CanvasModel {
  return { rules: model.rules.map((rule) => (rule.id === ruleId ? next : rule)) };
}

/** The version a 409 version conflict says the workflow is at now, or null when the answer does not say. */
export function currentVersionOf(details: unknown): number | null {
  const record = typeof details === "object" && details !== null ? details : null;
  const value = record !== null && "currentVersion" in record ? record.currentVersion : null;
  return typeof value === "number" ? value : null;
}

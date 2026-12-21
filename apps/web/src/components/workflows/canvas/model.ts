import { workflowV2 } from "@axon/shared-types";

// The canvas model (spec 080, T050, R2 and R15). The canvas (pointer) and the outline
// (keyboard) edit one model through the helpers below, so both paths change the same data.
//
// Every helper is pure. It returns a new model, or the model it was given when it changed
// nothing, so a caller can tell a no-op by identity. A rule is copied before it is edited,
// so the model it was given is never mutated.

export type RuleInput = workflowV2.RuleInput;
export type Step = workflowV2.Step;
export type ActionStep = workflowV2.ActionStep;
export type BranchStep = workflowV2.BranchStep;
export type WaitStep = workflowV2.WaitStep;
export type WaitDuration = workflowV2.WaitDuration;
export type RuleTrigger = workflowV2.RuleTrigger;
export type ConditionGroup = workflowV2.ConditionGroup;
export type TriggerType = workflowV2.TriggerType;
export type ActionType = workflowV2.ActionType;

export type CanvasModel = { rules: RuleInput[] };

/** What the person is editing: a rule's trigger, its rule-level conditions, or one step. */
export type Selection =
  | { kind: "trigger" | "conditions"; ruleKey: string }
  | { kind: "step"; ruleKey: string; stepId: string };

/** Where a connection starts: the trigger or conditions (root), a step (next), or a branch arm. */
export type Anchor =
  | { kind: "root" }
  | { kind: "next"; stepId: string }
  | { kind: "arm"; stepId: string; arm: "then" | "else" };

export const MAX_RULES = workflowV2.MAX_RULES_PER_WORKFLOW;
export const MAX_STEPS = workflowV2.MAX_STEPS_PER_RULE;
const MAX_DEPTH = workflowV2.MAX_BRANCH_DEPTH;

export function newId(): string {
  return crypto.randomUUID();
}

/**
 * The key a rule is known by on the canvas. A rule with an id uses it, so node ids stay
 * the same across saves. A rule without one (an older payload) uses its position.
 */
export function ruleKeyOf(rule: RuleInput, index: number): string {
  return rule.id ?? `#${index}`;
}

export function hasOwn(object: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(object, key);
}

export function isTriggerType(value: string): value is TriggerType {
  return (workflowV2.TRIGGER_TYPES as readonly string[]).includes(value);
}

export function isActionType(value: string): value is ActionType {
  return (workflowV2.ACTION_TYPES as readonly string[]).includes(value);
}

// ─── Factories ───────────────────────────────────────────────────────

/** A new rule starts turned off, with no conditions and no steps (FR-045). */
export function newRule(id: string = newId()): RuleInput {
  return {
    id,
    trigger: { type: "task.created", config: {} },
    conditions: { match: "all", items: [] },
    steps: [],
    layout: {},
    isActive: false,
    runOnWorkflowChanges: false,
  };
}

/** A new action step. Its type is chosen after it is added, so it starts empty. It does not stop the rule when it fails (FR-016). */
export function newAction(type = ""): ActionStep {
  return { id: newId(), kind: "action", type, config: {}, stopOnError: false };
}

export function newBranch(): BranchStep {
  return { id: newId(), kind: "branch", conditions: { match: "all", items: [] }, then: [], else: [] };
}

export function newWait(): WaitStep {
  return { id: newId(), kind: "wait", duration: { amount: 1, unit: "hours" } };
}

// ─── Reading the tree ────────────────────────────────────────────────

type Placement = { list: Step[]; index: number };

/** Where a step sits: the list that holds it, and its index there. Searches branch arms too. */
export function locate(steps: Step[], stepId: string): Placement | null {
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index];
    if (step === undefined) continue;
    if (step.id === stepId) return { list: steps, index };
    if (step.kind === "branch") {
      const inner = locate(step.then, stepId) ?? locate(step.else, stepId);
      if (inner !== null) return inner;
    }
  }
  return null;
}

export function findStep(steps: Step[], stepId: string): Step | undefined {
  const at = locate(steps, stepId);
  return at === null ? undefined : at.list[at.index];
}

/** The depth of a step (root steps are at depth 1), or null when the step is not in the tree. */
function depthOf(steps: Step[], stepId: string, depth = 1): number | null {
  for (const step of steps) {
    if (step.id === stepId) return depth;
    if (step.kind === "branch") {
      const inner = depthOf(step.then, stepId, depth + 1) ?? depthOf(step.else, stepId, depth + 1);
      if (inner !== null) return inner;
    }
  }
  return null;
}

/** How many branch levels a step's subtree holds: 0 for a step that is not a branch. */
function branchLevels(step: Step): number {
  if (step.kind !== "branch") return 0;
  return 1 + Math.max(0, ...step.then.map(branchLevels), ...step.else.map(branchLevels));
}

/** How many steps a list holds in all, the steps inside branch arms included. */
export function countSteps(steps: Step[]): number {
  let total = 0;
  for (const step of steps) {
    total += 1;
    if (step.kind === "branch") total += countSteps(step.then) + countSteps(step.else);
  }
  return total;
}

/** Every step id in a list, the ids inside branch arms included. */
function idsIn(steps: Step[], out: string[] = []): string[] {
  for (const step of steps) {
    out.push(step.id);
    if (step.kind === "branch") {
      idsIn(step.then, out);
      idsIn(step.else, out);
    }
  }
  return out;
}

/** The branch whose arm holds the step directly, or null when the step is at the root of the rule. */
export function enclosingBranch(steps: Step[], stepId: string): BranchStep | null {
  for (const step of steps) {
    if (step.kind !== "branch") continue;
    if (step.then.some((item) => item.id === stepId) || step.else.some((item) => item.id === stepId)) return step;
    const inner = enclosingBranch(step.then, stepId) ?? enclosingBranch(step.else, stepId);
    if (inner !== null) return inner;
  }
  return null;
}

/** The branch that sits directly before the step in its own list, or null. */
export function branchBefore(steps: Step[], stepId: string): BranchStep | null {
  const at = locate(steps, stepId);
  if (at === null || at.index === 0) return null;
  const previous = at.list[at.index - 1];
  return previous?.kind === "branch" ? previous : null;
}

function containsStep(step: Step, stepId: string): boolean {
  if (step.id === stepId) return true;
  return step.kind === "branch" && (step.then.some((s) => containsStep(s, stepId)) || step.else.some((s) => containsStep(s, stepId)));
}

/**
 * The steps that run before a step on its own path: the earlier siblings of the step and of
 * each branch it sits in. A step in a branch arm does not see the steps after its branch.
 * Null when the step is not in the tree.
 */
export function precedingSteps(steps: Step[], stepId: string): Step[] | null {
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index];
    if (step === undefined) continue;
    if (step.id === stepId) return steps.slice(0, index);
    if (step.kind === "branch") {
      const inner = precedingSteps(step.then, stepId) ?? precedingSteps(step.else, stepId);
      if (inner !== null) return [...steps.slice(0, index), ...inner];
    }
  }
  return null;
}

export function indexOfRule(model: CanvasModel, ruleKey: string): number {
  return model.rules.findIndex((rule, index) => ruleKeyOf(rule, index) === ruleKey);
}

// ─── Editing ─────────────────────────────────────────────────────────

/**
 * Runs `edit` on a copy of one rule. `edit` returns false when it changed nothing or could
 * not apply, and then the model comes back as it was, the same object.
 */
function editRule(model: CanvasModel, ruleKey: string, edit: (rule: RuleInput) => boolean): CanvasModel {
  const index = indexOfRule(model, ruleKey);
  const current = model.rules[index];
  if (current === undefined) return model;
  const rule = structuredClone(current);
  if (!edit(rule)) return model;
  const rules = model.rules.slice();
  rules[index] = rule;
  return { rules };
}

/**
 * May `step` be added at list depth `depth` of the rule? The rule stays within 50 steps, and a
 * branch stays within 5 levels (the server's limits, `stepDepthProblem`).
 */
function mayAdd(rule: RuleInput, depth: number, step: Step): boolean {
  if (countSteps(rule.steps) + countSteps([step]) > MAX_STEPS) return false;
  return !(step.kind === "branch" && depth > MAX_DEPTH);
}

/**
 * Inserts a step after `after`, or at the head of the rule's steps when `after` is "trigger".
 * Returns the same model when the step would break a limit.
 */
export function addStepAfter(model: CanvasModel, ruleKey: string, after: string | "trigger", step: Step): CanvasModel {
  return editRule(model, ruleKey, (rule) => {
    if (after === "trigger") {
      if (!mayAdd(rule, 1, step)) return false;
      rule.steps.unshift(step);
      return true;
    }
    const at = locate(rule.steps, after);
    const depth = depthOf(rule.steps, after);
    if (at === null || depth === null || !mayAdd(rule, depth, step)) return false;
    at.list.splice(at.index + 1, 0, step);
    return true;
  });
}

/**
 * Adds a branch after `after` (a step id, or "trigger" for the head of the rule). Its arms start
 * empty. Returns the same model beyond 5 levels of branches or 50 steps in the rule.
 */
export function addBranchAfter(model: CanvasModel, ruleKey: string, after: string | "trigger", branch: BranchStep = newBranch()): CanvasModel {
  return addStepAfter(model, ruleKey, after, branch);
}

/** Appends a step to one arm of a branch (the arm may be empty). Same limits as `addStepAfter`. */
export function addStepToArm(model: CanvasModel, ruleKey: string, branchId: string, arm: "then" | "else", step: Step): CanvasModel {
  return editRule(model, ruleKey, (rule) => {
    const host = findStep(rule.steps, branchId);
    const depth = depthOf(rule.steps, branchId);
    if (host?.kind !== "branch" || depth === null || !mayAdd(rule, depth + 1, step)) return false;
    host[arm].push(step);
    return true;
  });
}

/**
 * Moves a step one place up or down in its own list. A step at the edge of its list (the
 * first step of a branch arm moving up, for example) does not move: arms are never crossed.
 */
export function moveStep(model: CanvasModel, ruleKey: string, stepId: string, direction: "up" | "down"): CanvasModel {
  return editRule(model, ruleKey, (rule) => {
    const at = locate(rule.steps, stepId);
    if (at === null) return false;
    const target = direction === "up" ? at.index - 1 : at.index + 1;
    if (target < 0 || target >= at.list.length) return false;
    const moved = at.list[at.index];
    const other = at.list[target];
    if (moved === undefined || other === undefined) return false;
    at.list[at.index] = other;
    at.list[target] = moved;
    return true;
  });
}

/**
 * Deletes a step. A branch takes its arms with it. The layout positions of the step and of
 * every step inside it go too, so no stale position is written back on save.
 */
export function deleteStep(model: CanvasModel, ruleKey: string, stepId: string): CanvasModel {
  return editRule(model, ruleKey, (rule) => {
    const at = locate(rule.steps, stepId);
    if (at === null) return false;
    const [removed] = at.list.splice(at.index, 1);
    if (removed === undefined) return false;
    for (const id of idsIn([removed])) delete rule.layout[id];
    return true;
  });
}

export function setStepConfig(model: CanvasModel, ruleKey: string, stepId: string, config: Record<string, unknown>): CanvasModel {
  return editRule(model, ruleKey, (rule) => {
    const step = findStep(rule.steps, stepId);
    if (step?.kind !== "action") return false;
    step.config = config;
    return true;
  });
}

/** Turns "stop the rule if this step fails" on or off for an action (FR-016). */
export function setStepStopOnError(model: CanvasModel, ruleKey: string, stepId: string, stopOnError: boolean): CanvasModel {
  return editRule(model, ruleKey, (rule) => {
    const step = findStep(rule.steps, stepId);
    if (step?.kind !== "action" || step.stopOnError === stopOnError) return false;
    step.stopOnError = stopOnError;
    return true;
  });
}

/** Changes an action's type. Its settings start again, since they belong to the old type. */
export function setActionType(model: CanvasModel, ruleKey: string, stepId: string, type: string): CanvasModel {
  return editRule(model, ruleKey, (rule) => {
    const step = findStep(rule.steps, stepId);
    if (step?.kind !== "action" || step.type === type) return false;
    step.type = type;
    step.config = {};
    return true;
  });
}

export function setWaitDuration(model: CanvasModel, ruleKey: string, stepId: string, duration: WaitDuration): CanvasModel {
  return editRule(model, ruleKey, (rule) => {
    const step = findStep(rule.steps, stepId);
    if (step?.kind !== "wait") return false;
    step.duration = duration;
    return true;
  });
}

/** Sets the rule's conditions, or a branch's when `stepId` names a branch. */
export function setConditions(model: CanvasModel, ruleKey: string, group: ConditionGroup, stepId?: string): CanvasModel {
  return editRule(model, ruleKey, (rule) => {
    if (stepId === undefined) {
      rule.conditions = group;
      return true;
    }
    const step = findStep(rule.steps, stepId);
    if (step?.kind !== "branch") return false;
    step.conditions = group;
    return true;
  });
}

export function setTrigger(model: CanvasModel, ruleKey: string, trigger: RuleTrigger): CanvasModel {
  return editRule(model, ruleKey, (rule) => {
    rule.trigger = trigger;
    return true;
  });
}

export function setRuleActive(model: CanvasModel, ruleKey: string, active: boolean): CanvasModel {
  return editRule(model, ruleKey, (rule) => {
    if (rule.isActive === active) return false;
    rule.isActive = active;
    return true;
  });
}

/** Turns "also run when the change comes from another workflow" on or off for one rule. */
export function setRuleChaining(model: CanvasModel, ruleKey: string, on: boolean): CanvasModel {
  return editRule(model, ruleKey, (rule) => {
    if (rule.runOnWorkflowChanges === on) return false;
    rule.runOnWorkflowChanges = on;
    return true;
  });
}

export function addRule(model: CanvasModel, rule: RuleInput = newRule()): CanvasModel {
  if (model.rules.length >= MAX_RULES) return model;
  return { rules: [...model.rules, rule] };
}

export function deleteRule(model: CanvasModel, ruleKey: string): CanvasModel {
  const index = indexOfRule(model, ruleKey);
  if (index < 0) return model;
  return { rules: model.rules.filter((_, position) => position !== index) };
}

/**
 * Makes `targetId` the step that follows `from`, or the first step of a branch arm, or the
 * first step of the rule. The target moves with its arms. A step cannot go under itself, and
 * a move that would nest branches deeper than the limit is refused. A move that leaves the
 * structure as it was is refused too. Either way the model comes back as the same object.
 */
export function connectStep(model: CanvasModel, ruleKey: string, from: Anchor, targetId: string): CanvasModel {
  if (from.kind !== "root" && from.stepId === targetId) return model;
  return editRule(model, ruleKey, (rule) => {
    const at = locate(rule.steps, targetId);
    if (at === null) return false;
    const moved = at.list[at.index];
    if (moved === undefined) return false;
    if (from.kind !== "root" && containsStep(moved, from.stepId)) return false;
    const before = JSON.stringify(rule.steps);

    // Take the step out first, so the destination is found in the list as it will be.
    at.list.splice(at.index, 1);
    let destination: Step[];
    let index: number;
    let depth: number;
    if (from.kind === "root") {
      destination = rule.steps;
      index = 0;
      depth = 1;
    } else if (from.kind === "next") {
      const place = locate(rule.steps, from.stepId);
      const level = depthOf(rule.steps, from.stepId);
      if (place === null || level === null) return false;
      destination = place.list;
      index = place.index + 1;
      depth = level;
    } else {
      const host = findStep(rule.steps, from.stepId);
      const level = depthOf(rule.steps, from.stepId);
      if (host?.kind !== "branch" || level === null) return false;
      destination = host[from.arm];
      index = 0;
      depth = level + 1;
    }

    const levels = branchLevels(moved);
    if (levels > 0 && depth + levels - 1 > MAX_DEPTH) return false;
    destination.splice(index, 0, moved);
    return JSON.stringify(rule.steps) !== before;
  });
}

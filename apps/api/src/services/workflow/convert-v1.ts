// The v1 → v2 mapping of one stored rule (spec 080, T026, data-model.md "Conversion", R19).
//
// Pure: no database and no clock. Two callers use it: the conversion script
// (scripts/convert-workflow-rules-v2.ts) and the snapshot restore adapter
// (entity-snapshot/adapters/workflow.adapter.ts), so a version saved before 080
// converts the same way on either path. A rule that cannot be mapped returns
// `{ ok: false, reason }`; nothing is guessed.
//
// The returned rule always has `isActive: true` and `runOnWorkflowChanges: false`.
// The caller keeps the stored `isActive` (the script turns a failed rule off).

import { randomUUID } from "node:crypto";
import { workflowV2 } from "@axon/shared-types";

/** The old columns of a v1 rule. `conditionLogic` is null for a row that has none. */
export type LegacyRuleFields = {
  trigger: unknown;
  conditions: unknown;
  conditionLogic: string | null;
  actions: unknown;
};

export type ConvertResult =
  | { ok: true; rule: workflowV2.RuleInput; notes: string[] }
  | { ok: false; reason: string };

type Obj = Record<string, unknown>;
type Field = workflowV2.ConditionField;
type Kind = workflowV2.ConditionFieldKind;
type Condition = workflowV2.Condition;
type Group = workflowV2.ConditionGroup;
type Step = workflowV2.Step;

/** A rule that cannot be mapped. Thrown inside the mapping, turned into a reason once, at the top. */
class Refusal extends Error {}

function refuse(reason: string): never {
  throw new Refusal(reason);
}

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isTriggerType(value: string): value is workflowV2.TriggerType {
  return Object.hasOwn(workflowV2.TRIGGERS, value);
}

function isActionType(value: string): value is workflowV2.ActionType {
  return Object.hasOwn(workflowV2.ACTIONS, value);
}

/** Old trigger names that moved to a new name. */
const RENAMED_TRIGGERS: ReadonlyMap<string, string> = new Map([
  ["section.task_entered", "task.entered_section"],
  ["task.due_date_approaching", "task.due_soon"],
]);

/** Old trigger names with no equivalent: a rule using one is refused, never guessed. */
const REMOVED_TRIGGERS: ReadonlyMap<string, string> = new Map([
  ["integration.event_received", "the trigger type integration.event_received was removed"],
]);

function compact(value: Obj): Obj {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));
}

function upper(value: unknown): unknown {
  return typeof value === "string" ? value.toUpperCase() : value;
}

/** Moves an old setting to its new name, unless the new name is already set. */
function renameKey(config: Obj, from: string, to: string): void {
  if (!Object.hasOwn(config, from)) return;
  if (config[to] === undefined) config[to] = config[from];
  delete config[from];
}

/** Renames the settings whose names moved for one trigger type (the old editors' names to the schema's). */
function renamedTriggerConfig(type: string, old: Obj): Obj {
  const config: Obj = { ...old };
  switch (type) {
    case "task.status_changed":
      renameKey(config, "from", "fromStatus");
      renameKey(config, "to", "toStatus");
      break;
    case "task.priority_changed":
      renameKey(config, "to", "toPriority");
      renameKey(config, "priority", "toPriority");
      if (config["toPriority"] !== undefined) config["toPriority"] = upper(config["toPriority"]);
      break;
    case "task.due_soon":
      renameKey(config, "daysAhead", "days");
      break;
    case "task.assigned":
      renameKey(config, "userId", "toUserId");
      break;
    default:
      break;
  }
  return config;
}

function convertTrigger(raw: unknown, notes: string[]): workflowV2.RuleTrigger {
  const source: Obj = isObj(raw) ? raw : {};
  const oldType = source["type"];
  if (typeof oldType !== "string") refuse("the rule has no trigger type");
  const removed = REMOVED_TRIGGERS.get(oldType);
  if (removed !== undefined) refuse(removed);

  const rawConfig = source["config"];
  const oldConfig: Obj = isObj(rawConfig) ? rawConfig : {};
  // A cron schedule is converted only when its settings already read as a schedule (see ScheduleConfigSchema).
  const mapped = oldType === "schedule.cron" ? "schedule" : (RENAMED_TRIGGERS.get(oldType) ?? oldType);
  if (!isTriggerType(mapped)) refuse(`unknown trigger type ${oldType}`);

  const renamed = renamedTriggerConfig(mapped, oldConfig);
  const parsed = workflowV2.TRIGGERS[mapped].configSchema.safeParse(renamed);
  if (!parsed.success) {
    if (oldType === "schedule.cron") refuse("a cron schedule cannot be converted: set the schedule again");
    refuse(`trigger ${mapped}: ${parsed.error.issues[0]?.message ?? "the settings are not valid"}`);
  }
  const config: Obj = isObj(parsed.data) ? parsed.data : {};
  for (const key of Object.keys(renamed)) {
    if (!Object.hasOwn(config, key)) notes.push(`trigger ${mapped}: ${key} is no longer used and was dropped`);
  }
  return { type: mapped, config };
}

/** The kind of a condition path, from the trigger's own fields (an exact path, or the wildcard covering it). */
function fieldKind(fields: readonly Field[], path: string): Kind | null {
  const exact = fields.find((field) => field.path === path);
  if (exact !== undefined) return exact.kind;
  const wildcard = fields.find((field) => field.path.endsWith(".*") && path.startsWith(field.path.slice(0, -1)));
  return wildcard?.kind ?? null;
}

/** The path an old field name means: a bare name is a task field (`status` becomes `task.status`). */
function pathOf(field: string): string {
  if (field === "changed" || field.includes(".")) return field;
  return `task.${field}`;
}

/** The new operator for an old one, given the field's kind. Anything with no equivalent is refused. */
function operatorOf(kind: Kind, op: string): workflowV2.ConditionOperator {
  switch (op) {
    case "is_empty":
      return "is_empty";
    case "is_not_empty":
      return "is_not_empty";
    case "equals":
      if (kind === "text" || kind === "number") return "equals";
      if (kind === "date" || kind === "datetime") return "on";
      if (kind === "choice" || kind === "person") return "is";
      break;
    case "not_equals":
      if (kind === "text" || kind === "number") return "not_equals";
      if (kind === "choice" || kind === "person") return "is_not";
      break;
    case "contains":
      if (kind === "text" || kind === "list" || kind === "people") return "contains";
      break;
    case "not_contains":
      if (kind === "text" || kind === "list") return "not_contains";
      break;
    case "greater_than":
      // The old date editor labelled this operator "after".
      if (kind === "number") return "greater_than";
      if (kind === "date" || kind === "datetime") return "after";
      break;
    case "less_than":
      // The old date editor labelled this operator "before".
      if (kind === "number") return "less_than";
      if (kind === "date" || kind === "datetime") return "before";
      break;
    case "is_in":
      if (kind === "choice" || kind === "person") return "is_one_of";
      break;
    case "not_in":
      if (kind === "choice" || kind === "person") return "is_not_one_of";
      break;
    case "matches_regex":
      refuse("regular-expression conditions are not supported");
    default:
      break;
  }
  refuse(`the operator ${op} does not apply to ${kind} fields`);
}

/** The old value as the new operator reads it: lists for the "is one of" pair, numbers for number fields. */
function valueOf(kind: Kind, op: workflowV2.ConditionOperator, value: unknown): workflowV2.ConditionValue {
  if (op === "is_empty" || op === "is_not_empty" || value === undefined) return null;
  if (op === "is_one_of" || op === "is_not_one_of") {
    if (typeof value === "string") {
      return value
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item !== "");
    }
    if (Array.isArray(value)) {
      return value.filter((item): item is string | number => typeof item === "string" || typeof item === "number");
    }
    refuse("the list of values is not readable");
  }
  if (kind === "number" && typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean" || value === null) {
    return value;
  }
  refuse("the value is not readable");
}

function oneCondition(raw: unknown, index: number, fields: readonly Field[]): Condition {
  const label = `condition ${index + 1}`;
  if (!isObj(raw)) refuse(`${label} is not readable`);
  const field = raw["field"];
  const op = raw["operator"];
  if (typeof field !== "string" || typeof op !== "string") refuse(`${label} has no field or operator`);
  const path = pathOf(field);
  const kind = fieldKind(fields, path);
  if (kind === null) refuse(`${label}: ${path} is not a field this trigger offers`);
  const operator = operatorOf(kind, op);
  const value = valueOf(kind, operator, raw["value"]);
  const problem = workflowV2.conditionProblem(kind, operator, value);
  if (problem !== null) refuse(`${label}: ${problem}`);
  return { id: randomUUID(), field: path, op: operator, value };
}

// ─── Condition logic: "AND", "OR", or an expression such as "(1 AND 2) OR 3" ────

type Expr = { kind: "ref"; index: number } | { kind: "and" | "or"; items: Expr[] };

const MAX_LOGIC_TOKENS = 100;

function tokenize(text: string): string[] {
  const tokens = text.match(/\(|\)|AND|OR|\d+/g) ?? [];
  // Anything the tokens do not cover (NOT, a letter, a stray symbol) is refused, not skipped.
  if (text.replace(/\s/g, "") !== tokens.join("") || tokens.length > MAX_LOGIC_TOKENS) {
    refuse("the condition logic is not understood; use AND, OR and brackets");
  }
  return tokens;
}

/** Recursive descent: OR binds loosest, AND tighter, brackets group. Numbers are 1-based condition positions. */
function parseLogic(text: string): Expr {
  const tokens = tokenize(text);
  let at = 0;

  function atom(): Expr {
    const token = tokens[at];
    at++;
    if (token === "(") {
      const inner = orExpr();
      if (tokens[at] !== ")") refuse("the condition logic has an unclosed bracket");
      at++;
      return inner;
    }
    if (token !== undefined && /^\d+$/.test(token)) return { kind: "ref", index: Number(token) };
    refuse("the condition logic is not understood; use AND, OR and brackets");
  }

  function joined(word: "AND" | "OR", operand: () => Expr): Expr {
    const items: Expr[] = [operand()];
    while (tokens[at] === word) {
      at++;
      items.push(operand());
    }
    const only = items.length === 1 ? items[0] : undefined;
    if (only !== undefined) return only;
    return { kind: word === "AND" ? "and" : "or", items };
  }

  function andExpr(): Expr {
    return joined("AND", atom);
  }

  function orExpr(): Expr {
    return joined("OR", andExpr);
  }

  const tree = orExpr();
  if (at !== tokens.length) refuse("the condition logic is not understood; use AND, OR and brackets");
  return tree;
}

function nodeOf(expr: Expr, conditions: readonly Condition[], used: Set<number>): Condition | Group {
  if (expr.kind === "ref") {
    const condition = expr.index >= 1 ? conditions[expr.index - 1] : undefined;
    if (condition === undefined) refuse(`the condition logic names condition ${expr.index}, which does not exist`);
    if (used.has(expr.index)) refuse(`condition ${expr.index} is used more than once in the condition logic`);
    used.add(expr.index);
    return condition;
  }
  return {
    match: expr.kind === "and" ? "all" : "any",
    items: expr.items.map((item) => nodeOf(item, conditions, used)),
  };
}

function conditionsOf(raw: unknown, logic: string | null, fields: readonly Field[], notes: string[]): Group {
  if (raw !== undefined && raw !== null && !Array.isArray(raw)) refuse("the conditions are not a list");
  const list: unknown[] = Array.isArray(raw) ? raw : [];
  const conditions = list.map((item, index) => oneCondition(item, index, fields));
  const text = (logic ?? "AND").trim().toUpperCase();
  if (text === "AND") return { match: "all", items: conditions };
  if (text === "OR") return { match: "any", items: conditions };

  const used = new Set<number>();
  const root = nodeOf(parseLogic(text), conditions, used);
  for (let position = 1; position <= conditions.length; position++) {
    if (!used.has(position)) notes.push(`condition ${position} is not used in the condition logic and was dropped`);
  }
  return "op" in root ? { match: "all", items: [root] } : root;
}

// ─── Actions and branches ────────────────────────────────────────────────────

type StepContext = { fields: readonly Field[]; notes: string[] };

function labelFor(prefix: string, index: number): string {
  return prefix === "" ? `${index + 1}` : `${prefix}.${index + 1}`;
}

function noteDropped(notes: string[], label: string, config: Obj, known: readonly string[]): void {
  for (const key of Object.keys(config)) {
    if (!known.includes(key)) notes.push(`action ${label}: ${key} is no longer used and was dropped`);
  }
}

/** A recipient: "assignee" and "creator" name the task's people, anything else is a member's id. */
function recipientOf(value: unknown): Obj {
  if (value === "assignee") return { kind: "assignee" };
  if (value === "creator") return { kind: "creator" };
  if (typeof value === "string" && value !== "") return { kind: "user", userId: value };
  refuse("a recipient is not readable");
}

function recipientsOf(to: unknown): Obj[] {
  const list: unknown[] = Array.isArray(to) ? to : [to];
  const present = list.filter((item) => item !== undefined && item !== null && item !== "");
  if (present.length === 0) refuse("choose the recipients");
  return present.map(recipientOf);
}

/** The assignment target. "assignee" (reassign to the current person) has no equivalent: refused. */
function assigneeTargetOf(raw: unknown): Obj {
  if (raw === "assignee") refuse("assigning to the current assignee has no equivalent; choose a person");
  if (raw === null || raw === undefined || raw === "" || raw === "unassigned") return { kind: "unassigned" };
  if (raw === "creator") return { kind: "creator" };
  if (typeof raw === "string") return { kind: "user", userId: raw };
  refuse("the assignee is not readable");
}

/** The config of one old action in the new names. Settings no longer used are noted and left out. */
function legacyActionConfig(type: workflowV2.ActionType, c: Obj, label: string, notes: string[]): Obj {
  switch (type) {
    case "task.set_status":
      noteDropped(notes, label, c, ["status", "value"]);
      return { status: c["status"] ?? c["value"] };
    case "task.set_assignee": {
      noteDropped(notes, label, c, ["to", "assignTo", "userId", "value"]);
      const assignTo = c["assignTo"];
      const raw =
        c["to"] !== undefined
          ? c["to"]
          : assignTo !== undefined && assignTo !== "user"
            ? assignTo
            : (c["userId"] ?? c["value"] ?? null);
      return { to: assigneeTargetOf(raw) };
    }
    case "task.set_priority":
      noteDropped(notes, label, c, ["priority", "value"]);
      return { priority: upper(c["priority"] ?? c["value"]) };
    case "task.set_due_date":
      noteDropped(notes, label, c, ["date", "expression"]);
      return { date: c["date"] ?? c["expression"] };
    case "task.move_section":
      noteDropped(notes, label, c, ["projectId", "sectionId"]);
      if (c["sectionId"] === undefined && c["sectionName"] !== undefined) {
        refuse("a section named by its name cannot be resolved; choose the section again");
      }
      if (c["projectId"] === undefined) refuse("choose the project and section again");
      return compact({ projectId: c["projectId"], sectionId: c["sectionId"] });
    case "task.move_project":
      noteDropped(notes, label, c, ["projectId", "sectionId", "workspaceId"]);
      return compact({ projectId: c["projectId"], sectionId: c["sectionId"] });
    case "task.create":
      noteDropped(notes, label, c, ["title", "projectId", "sectionId", "priority"]);
      return compact({
        title: c["title"],
        projectId: c["projectId"],
        sectionId: c["sectionId"],
        priority: upper(c["priority"]),
      });
    case "task.create_subtask":
      noteDropped(notes, label, c, ["title"]);
      return compact({ title: c["title"] });
    case "notification.send": {
      noteDropped(notes, label, c, ["to", "title", "message", "body"]);
      const title = c["title"] ?? c["message"] ?? "Workflow notification";
      const body = c["title"] !== undefined ? (c["message"] ?? c["body"]) : c["body"];
      return compact({ recipients: recipientsOf(c["to"]), title, body });
    }
    case "email.send":
      noteDropped(notes, label, c, ["to", "subject", "body"]);
      return compact({ recipients: recipientsOf(c["to"]), subject: c["subject"], body: c["body"] });
    case "webhook.deliver":
      noteDropped(notes, label, c, ["endpointId", "payload"]);
      if (c["endpointId"] === undefined) refuse("choose an outbound endpoint; a web address cannot be used");
      return compact({ endpointId: c["endpointId"], payload: c["payload"] });
    case "workflow.run":
      noteDropped(notes, label, c, ["workflowId"]);
      return { workflowId: c["workflowId"] };
    default:
      // Every other action keeps its settings; the schema check below decides.
      return c;
  }
}

function actionStep(type: string, config: Obj, ctx: StepContext, label: string): Step {
  if (!isActionType(type)) refuse(`unknown action type ${type}`);
  const converted = legacyActionConfig(type, config, label, ctx.notes);
  const parsed = workflowV2.ACTIONS[type].configSchema.safeParse(converted);
  if (!parsed.success) refuse(`${type}: ${parsed.error.issues[0]?.message ?? "the settings are not valid"}`);
  const data: Obj = isObj(parsed.data) ? parsed.data : {};
  for (const key of Object.keys(converted)) {
    if (!Object.hasOwn(data, key)) ctx.notes.push(`action ${label}: ${key} is no longer used and was dropped`);
  }
  return { id: randomUUID(), kind: "action", type, config: data, stopOnError: false };
}

function branchStep(raw: Obj, ctx: StepContext, label: string): Step {
  // The old editors wrote `condition` (one object) or `conditions` (a list); both read as a list, all of which must hold.
  const rawConditions = raw["conditions"] ?? raw["condition"];
  const list: unknown[] = Array.isArray(rawConditions)
    ? rawConditions
    : rawConditions === undefined || rawConditions === null
      ? []
      : [rawConditions];
  const conditions = list.map((item, index) => oneCondition(item, index, ctx.fields));
  const group: Group = { match: "all", items: conditions };
  return {
    id: randomUUID(),
    kind: "branch",
    conditions: group,
    then: stepsOf(raw["thenActions"] ?? raw["ifTrue"], ctx, `${label}.then`),
    else: stepsOf(raw["elseActions"] ?? raw["ifFalse"], ctx, `${label}.else`),
  };
}

function stepOf(raw: unknown, ctx: StepContext, label: string): Step {
  const type = isObj(raw) ? raw["type"] : undefined;
  if (!isObj(raw) || typeof type !== "string") refuse(`action ${label} has no type`);
  if (type === "conditional_branch") return branchStep(raw, ctx, label);
  if (type === "integration.push") refuse(`action ${label}: the action integration.push was removed`);
  const rawConfig = raw["config"];
  const config: Obj = isObj(rawConfig) ? rawConfig : {};
  try {
    return actionStep(type, config, ctx, label);
  } catch (error) {
    if (error instanceof Refusal) refuse(`action ${label}: ${error.message}`);
    throw error;
  }
}

function stepsOf(raw: unknown, ctx: StepContext, prefix: string): Step[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) refuse("the actions are not a list");
  return raw.map((entry, index) => stepOf(entry, ctx, labelFor(prefix, index)));
}

// ─── The rule ────────────────────────────────────────────────────────────────

/**
 * Maps one v1 rule to a v2 rule. `notes` lists what was dropped or renamed on the way
 * (a setting no longer used, an unused condition). A refused rule has no notes.
 */
export function convertV1Rule(old: LegacyRuleFields): ConvertResult {
  const notes: string[] = [];
  try {
    const trigger = convertTrigger(old.trigger, notes);
    const fields = workflowV2.TRIGGERS[trigger.type].conditionFields(trigger.config);
    const conditions = conditionsOf(old.conditions, old.conditionLogic, fields, notes);
    const steps = stepsOf(old.actions, { fields, notes }, "");

    const problem = workflowV2.stepProblems(steps)[0];
    if (problem !== undefined) refuse(problem.problem);

    const parsed = workflowV2.RuleInputSchema.safeParse({
      trigger,
      conditions,
      steps,
      layout: {},
      isActive: true,
      runOnWorkflowChanges: false,
    });
    if (!parsed.success) {
      refuse(`the converted rule does not match the rule shape: ${parsed.error.issues[0]?.message ?? "invalid"}`);
    }
    return { ok: true, rule: parsed.data, notes };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, reason: error.message };
    throw error;
  }
}

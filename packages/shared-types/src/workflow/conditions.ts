import { z } from "zod";
import type { ConditionFieldKind } from "./fields.js";
import {
  calendarDayInZone,
  daysBetween,
  isoDayInZone,
  parseIsoDay,
} from "./schedule.js";

// Conditions (spec 080, R7 and contracts/catalogue.md "Condition operators by field kind").
//
// A rule's conditions are a tree of groups. A group matches "all" or "any" of
// its items, and nests at most MAX_GROUP_DEPTH levels deep. Each condition
// compares one typed path against a value. The operators allowed depend on the
// path's kind, so the same name (`equals`) can mean different things per kind.
//
// Comparison rules:
// - Text compares case-insensitively. `matches_pattern` uses `*` and `?` and a
//   bounded matcher, never a regular expression.
// - Dates compare as calendar days in the workspace time zone.
// - Choices, people and lists compare exactly (their values are keys and ids).
// - An empty actual value never coerces to 0 or "". Only the negated operators
//   (`not_equals`, `is_not`, `not_contains`, `is_not_one_of`) pass for it.
// - An empty group passes, so a rule with no conditions always runs.
// - A condition that cannot be evaluated does not pass, and does not stop the
//   others: it is recorded with reason `invalid_condition`.

export const MAX_GROUP_DEPTH = 3;
export const MAX_PATTERN_LENGTH = 200;
export const MAX_LIST_VALUES = 100;
export const MAX_DAYS_OFFSET = 3650;
/** Conditions allowed in one group tree, across all levels. */
export const MAX_CONDITIONS_PER_TREE = 100;
/** Stored result values are capped: text to this many characters, lists to MAX_STORED_LIST items. */
export const MAX_STORED_TEXT = 500;
export const MAX_STORED_LIST = 20;
const MAX_REASON_MESSAGE = 200;

// ─── Operators ───────────────────────────────────────────────────────

export const CONDITION_OPERATORS = [
  "equals",
  "not_equals",
  "contains",
  "not_contains",
  "starts_with",
  "ends_with",
  "matches_pattern",
  "greater_than",
  "less_than",
  "between",
  "on",
  "before",
  "after",
  "within_next_days",
  "within_last_days",
  "is",
  "is_not",
  "is_one_of",
  "is_not_one_of",
  "contains_any",
  "contains_all",
  "is_triggering_person",
  "is_true",
  "is_false",
  "includes",
  "is_empty",
  "is_not_empty",
] as const;

export type ConditionOperator = (typeof CONDITION_OPERATORS)[number];

export const ConditionOperatorSchema = z.enum(CONDITION_OPERATORS);

/** Operators that compare nothing, so a condition with them may omit `value` (stored as null). */
export const NO_VALUE_OPERATORS: readonly ConditionOperator[] = [
  "is_empty",
  "is_not_empty",
  "is_triggering_person",
  "is_true",
  "is_false",
];

const DATE_OPERATORS: readonly ConditionOperator[] = [
  "on",
  "before",
  "after",
  "between",
  "within_next_days",
  "within_last_days",
  "is_empty",
  "is_not_empty",
];

export const OPERATORS_BY_KIND: Readonly<Record<ConditionFieldKind, readonly ConditionOperator[]>> = {
  text: [
    "equals",
    "not_equals",
    "contains",
    "not_contains",
    "starts_with",
    "ends_with",
    "matches_pattern",
    "is_empty",
    "is_not_empty",
  ],
  number: ["equals", "not_equals", "greater_than", "less_than", "between", "is_empty", "is_not_empty"],
  date: DATE_OPERATORS,
  datetime: DATE_OPERATORS,
  choice: ["is", "is_not", "is_one_of", "is_not_one_of", "is_empty", "is_not_empty"],
  list: ["contains", "not_contains", "contains_any", "contains_all", "is_empty", "is_not_empty"],
  person: ["is", "is_not", "is_one_of", "is_triggering_person", "is_empty", "is_not_empty"],
  people: ["contains", "contains_any", "is_empty", "is_not_empty"],
  boolean: ["is_true", "is_false", "is_empty", "is_not_empty"],
  changed: ["includes", "is_empty", "is_not_empty"],
};

export function isOperatorAllowed(kind: ConditionFieldKind, op: string): boolean {
  const allowed: readonly string[] = OPERATORS_BY_KIND[kind];
  return allowed.includes(op);
}

// ─── Schemas ─────────────────────────────────────────────────────────

export type ConditionValue = string | number | boolean | null | (string | number)[];

export const ConditionValueSchema = z.union([
  z.string().max(2000),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.union([z.string().max(200), z.number()])).max(MAX_LIST_VALUES),
]);

export type Condition = {
  id: string;
  field: string;
  op: ConditionOperator;
  value: ConditionValue;
};

export type ConditionGroup = {
  match: "all" | "any";
  items: (Condition | ConditionGroup)[];
};

// The shape of one condition. `value` may be omitted for the operators in
// NO_VALUE_OPERATORS; for the others a missing value is reported at `value`.
const ConditionShapeSchema = z.object({
  id: z.string().min(1).max(64),
  field: z.string().min(1).max(200),
  op: ConditionOperatorSchema,
  value: ConditionValueSchema.optional(),
});

export const ConditionSchema: z.ZodType<Condition, z.ZodTypeDef, unknown> = ConditionShapeSchema.superRefine(
  (condition, ctx) => {
    if (condition.value === undefined && !NO_VALUE_OPERATORS.includes(condition.op)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["value"],
        message: `'${condition.op}' needs a value`,
      });
    }
  },
).transform((condition) => ({
  id: condition.id,
  field: condition.field,
  op: condition.op,
  value: condition.value ?? null,
}));

// Forwards the issues of a nested parse, so a report names the exact path
// (for example items.0.op) instead of the union as a whole.
function forward<T>(
  result: { success: true; data: T } | { success: false; error: z.ZodError },
  ctx: z.RefinementCtx,
): T {
  if (result.success) return result.data;
  for (const issue of result.error.issues) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: issue.message, path: issue.path });
  }
  return z.NEVER;
}

function looksLikeGroup(raw: object): boolean {
  return !("op" in raw) && !("field" in raw) && ("items" in raw || "match" in raw);
}

// One item of a group: a condition, or a nested group when the depth allows one.
function itemSchema(nestedGroup: z.ZodType<ConditionGroup, z.ZodTypeDef, unknown> | undefined): z.ZodType<
  Condition | ConditionGroup,
  z.ZodTypeDef,
  unknown
> {
  return z.unknown().transform((raw, ctx): Condition | ConditionGroup => {
    if (typeof raw === "object" && raw !== null && looksLikeGroup(raw)) {
      if (nestedGroup === undefined) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `groups nest at most ${MAX_GROUP_DEPTH} levels deep`,
        });
        return z.NEVER;
      }
      return forward(nestedGroup.safeParse(raw), ctx);
    }
    return forward(ConditionSchema.safeParse(raw), ctx);
  });
}

// Built per depth: a group at the deepest allowed level holds only conditions.
function groupSchemaAt(depth: number): z.ZodType<ConditionGroup, z.ZodTypeDef, unknown> {
  const nested = depth < MAX_GROUP_DEPTH ? groupSchemaAt(depth + 1) : undefined;
  return z.object({
    match: z.enum(["all", "any"]),
    items: z.array(itemSchema(nested)).max(50),
  });
}

export const ConditionGroupSchema: z.ZodType<ConditionGroup, z.ZodTypeDef, unknown> = groupSchemaAt(1);

export type GroupProblem = { conditionId?: string; problem: string };

/**
 * Structural problems of a group tree that the schema cannot express: more than
 * MAX_CONDITIONS_PER_TREE conditions in all, and condition ids used twice.
 * The kind-dependent checks are `conditionProblem`, once the field's kind is known.
 */
export function groupProblems(group: ConditionGroup): GroupProblem[] {
  const problems: GroupProblem[] = [];
  const seen = new Set<string>();
  let count = 0;
  const visit = (node: Condition | ConditionGroup): void => {
    if ("op" in node) {
      count++;
      if (seen.has(node.id)) {
        problems.push({ conditionId: node.id, problem: `condition id '${node.id}' is used more than once` });
      }
      seen.add(node.id);
      return;
    }
    for (const item of node.items) visit(item);
  };
  visit(group);
  if (count > MAX_CONDITIONS_PER_TREE) {
    problems.push({
      problem: `a group tree holds at most ${MAX_CONDITIONS_PER_TREE} conditions, found ${count}`,
    });
  }
  return problems;
}

// ─── Evaluation ──────────────────────────────────────────────────────

export type ResolvedValue = { kind: ConditionFieldKind; value: unknown };

export type ValueResolver = (path: string) => ResolvedValue;

export type EvaluationContext = {
  /** IANA zone for calendar-day comparisons. Defaults to UTC. */
  timeZone?: string;
  /** Evaluation time for relative date operators. Defaults to now. */
  now?: Date;
  /** The person who caused the event, for `is_triggering_person`. */
  actorId?: string | null;
};

export type ConditionResult = {
  conditionId: string;
  field: string;
  op: ConditionOperator;
  /** The expected value, capped for storage (see MAX_STORED_TEXT). */
  expected: ConditionValue;
  /** The actual value, capped for storage. */
  actual: unknown;
  passed: boolean;
  /** Why the condition did not pass, when the run should report it. */
  reason?: "pattern_too_slow" | "invalid_condition";
  /** A short plain message, set with `invalid_condition`. */
  message?: string;
};

export type GroupEvaluation = {
  passed: boolean;
  results: ConditionResult[];
  /** Pattern steps used by the whole tree (shared budget, see WILDCARD_STEP_BUDGET). */
  patternSteps: number;
};

/** A condition that cannot be evaluated: an operator not valid for the kind, or a value of the wrong type. */
export class ConditionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConditionError";
  }
}

type StepMeter = { used: number; limit: number };

type EvaluationEnv = {
  resolve: ValueResolver;
  timeZone: string;
  now: Date;
  actorId: string | null;
  results: ConditionResult[];
  meter: StepMeter;
};

/**
 * Evaluates a group tree. Every condition is evaluated and recorded, so the run
 * history can show each one; nothing short-circuits. All `matches_pattern`
 * conditions of the tree draw from one shared step budget.
 */
export function evaluateGroup(
  group: ConditionGroup,
  resolve: ValueResolver,
  context: EvaluationContext = {},
): GroupEvaluation {
  const env: EvaluationEnv = {
    resolve,
    timeZone: context.timeZone ?? "UTC",
    now: context.now ?? new Date(),
    actorId: context.actorId ?? null,
    results: [],
    meter: { used: 0, limit: WILDCARD_STEP_BUDGET },
  };
  const passed = evaluateGroupNode(group, env);
  return { passed, results: env.results, patternSteps: env.meter.used };
}

function evaluateNode(node: Condition | ConditionGroup, env: EvaluationEnv): boolean {
  if ("op" in node) {
    return evaluateCondition(node, env);
  }
  return evaluateGroupNode(node, env);
}

function evaluateGroupNode(group: ConditionGroup, env: EvaluationEnv): boolean {
  if (group.items.length === 0) return true;
  let allPassed = true;
  let anyPassed = false;
  for (const item of group.items) {
    if (evaluateNode(item, env)) {
      anyPassed = true;
    } else {
      allPassed = false;
    }
  }
  return group.match === "all" ? allPassed : anyPassed;
}

function evaluateCondition(condition: Condition, env: EvaluationEnv): boolean {
  const resolved = env.resolve(condition.field);
  let passed: boolean;
  let reason: "pattern_too_slow" | "invalid_condition" | undefined;
  let message: string | undefined;
  try {
    if (!isOperatorAllowed(resolved.kind, condition.op)) {
      throw new ConditionError(`'${condition.op}' is not an operator for ${resolved.kind} fields`);
    }
    if (condition.op === "matches_pattern") {
      const outcome = matchPatternCondition(resolved.value, condition.value, env.meter);
      passed = outcome.passed;
      reason = outcome.reason;
    } else {
      passed = applyOperator(resolved.kind, condition.op, resolved.value, condition.value, env);
    }
  } catch (error) {
    if (!(error instanceof ConditionError)) throw error;
    // One bad condition does not discard the others: it simply does not pass.
    passed = false;
    reason = "invalid_condition";
    message = error.message.length > MAX_REASON_MESSAGE
      ? error.message.slice(0, MAX_REASON_MESSAGE)
      : error.message;
  }
  env.results.push({
    conditionId: condition.id,
    field: condition.field,
    op: condition.op,
    expected: capExpected(condition.value),
    actual: capForStorage(resolved.value),
    passed,
    ...(reason === undefined ? {} : { reason }),
    ...(message === undefined ? {} : { message }),
  });
  return passed;
}

function applyOperator(
  kind: ConditionFieldKind,
  op: ConditionOperator,
  actual: unknown,
  expected: ConditionValue,
  env: EvaluationEnv,
): boolean {
  if (op === "is_empty") return isEmptyValue(actual);
  if (op === "is_not_empty") return !isEmptyValue(actual);
  switch (kind) {
    case "text":
      return applyText(op, actual, expected);
    case "number":
      return applyNumber(op, actual, expected);
    case "date":
    case "datetime":
      return applyDate(op, actual, expected, env);
    case "choice":
      return applyChoice(op, actual, expected);
    case "person":
      if (op === "is_triggering_person") {
        const value = textOf(actual);
        return value !== null && env.actorId !== null && value === env.actorId;
      }
      return applyChoice(op, actual, expected);
    case "list":
    case "people":
    case "changed":
      return applyList(op, actual, expected);
    case "boolean":
      return applyBoolean(op, actual);
  }
}

function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

// ─── Stored results ──────────────────────────────────────────────────

function capText(text: string): string {
  return text.length > MAX_STORED_TEXT ? `${text.slice(0, MAX_STORED_TEXT)}…` : text;
}

function capObjectText(value: unknown): string {
  if (value instanceof Date) {
    return capText(Number.isNaN(value.getTime()) ? "Invalid Date" : value.toISOString());
  }
  try {
    const json = JSON.stringify(value);
    return capText(json ?? String(value));
  } catch {
    // A BigInt or a circular object has no JSON text. The result still records.
    return "[unserialisable]";
  }
}

/** Caps an actual value for storage: text, lists and objects are shortened; numbers, booleans and null are kept. */
function capForStorage(value: unknown): unknown {
  if (value === undefined) return null;
  if (value === null || typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value === "string") return capText(value);
  if (Array.isArray(value)) {
    return value.slice(0, MAX_STORED_LIST).map((item: unknown) => capForStorage(item));
  }
  return capObjectText(value);
}

function capExpected(value: ConditionValue): ConditionValue {
  if (typeof value === "string") return capText(value);
  if (Array.isArray(value)) {
    return value
      .slice(0, MAX_STORED_LIST)
      .map((item) => (typeof item === "string" ? capText(item) : item));
  }
  return value;
}

// ─── Scalars ─────────────────────────────────────────────────────────

function textOf(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return null;
}

function scalarOf(expected: ConditionValue): string {
  if (typeof expected === "string") return expected;
  if (typeof expected === "number") return String(expected);
  throw new ConditionError("expected a single text or number value");
}

function listOfScalars(expected: ConditionValue): string[] {
  if (!Array.isArray(expected)) {
    throw new ConditionError("expected a list of values");
  }
  return expected.map((item) => String(item));
}

function listValueOf(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const items: string[] = [];
  for (const item of value) {
    if (typeof item === "string") items.push(item);
    else if (typeof item === "number") items.push(String(item));
  }
  return items;
}

// ─── Text ────────────────────────────────────────────────────────────

function applyText(op: ConditionOperator, actual: unknown, expected: ConditionValue): boolean {
  const value = textOf(actual)?.toLowerCase() ?? null;
  const target = scalarOf(expected).toLowerCase();
  switch (op) {
    case "equals":
      return value !== null && value === target;
    case "not_equals":
      return value === null || value !== target;
    case "contains":
      return value !== null && value.includes(target);
    case "not_contains":
      return value === null || !value.includes(target);
    case "starts_with":
      return value !== null && value.startsWith(target);
    case "ends_with":
      return value !== null && value.endsWith(target);
    default:
      throw new ConditionError(`'${String(op)}' is not a text operator`);
  }
}

export type WildcardOutcome = "match" | "no_match" | "too_slow";

/** Loop iterations a pattern evaluation may take, per evaluated group tree (FR-014). */
export const WILDCARD_STEP_BUDGET = 5_000_000;

/**
 * Runs the matcher against a meter. Each loop iteration is one step. Once the
 * meter passes its limit the answer is "too_slow", and every later call on the
 * same meter is "too_slow" straight away.
 */
function runWildcard(p: string, t: string, meter: StepMeter): WildcardOutcome {
  if (meter.used > meter.limit) return "too_slow";
  let pi = 0;
  let ti = 0;
  let starPi = -1;
  let starTi = 0;
  while (ti < t.length) {
    meter.used++;
    if (meter.used > meter.limit) return "too_slow";
    const pc = p[pi];
    // A pattern star is always a wildcard, even where the text has a literal "*".
    if (pi < p.length && pc === "*") {
      starPi = pi;
      starTi = ti;
      pi++;
    } else if (pi < p.length && (pc === "?" || pc === t[ti])) {
      pi++;
      ti++;
    } else if (starPi !== -1) {
      pi = starPi + 1;
      starTi++;
      ti = starTi;
    } else {
      return "no_match";
    }
  }
  while (pi < p.length && p[pi] === "*") {
    meter.used++;
    if (meter.used > meter.limit) return "too_slow";
    pi++;
  }
  return pi === p.length ? "match" : "no_match";
}

/**
 * Matches `text` against a pattern where `*` is any run of characters and `?` is
 * one character. Case-insensitive. Characters in either string are literal,
 * except that the pattern's `*` and `?` are the wildcards.
 *
 * Two pointers with one backtrack point (the last `*`). The work is
 * O(text × pattern): not linear, but bounded by `budget` steps. Past the budget
 * the answer is "too_slow". Never build a RegExp from user input here.
 */
export function matchWildcard(
  pattern: string,
  text: string,
  budget: number = WILDCARD_STEP_BUDGET,
): WildcardOutcome {
  return runWildcard(pattern.toLowerCase(), text.toLowerCase(), { used: 0, limit: budget });
}

/** Boolean form for callers that only need an answer. "too_slow" counts as no match. */
export function matchesWildcard(pattern: string, text: string): boolean {
  return matchWildcard(pattern, text) === "match";
}

type PatternOutcome = { passed: boolean; reason?: "pattern_too_slow" };

/** The `matches_pattern` operator. A pattern that runs out of the shared budget does not pass, and says why. */
function matchPatternCondition(actual: unknown, expected: ConditionValue, meter: StepMeter): PatternOutcome {
  const target = scalarOf(expected);
  if (target.length > MAX_PATTERN_LENGTH) {
    throw new ConditionError(`a pattern can be at most ${MAX_PATTERN_LENGTH} characters`);
  }
  const value = textOf(actual);
  if (value === null) return { passed: false };
  const outcome = runWildcard(target.toLowerCase(), value.toLowerCase(), meter);
  if (outcome === "too_slow") return { passed: false, reason: "pattern_too_slow" };
  return { passed: outcome === "match" };
}

// ─── Numbers ─────────────────────────────────────────────────────────

function numberOf(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function expectedNumber(expected: ConditionValue): number {
  if (typeof expected === "number" && Number.isFinite(expected)) return expected;
  throw new ConditionError("expected a number");
}

function expectedNumberRange(expected: ConditionValue): { low: number; high: number } {
  if (Array.isArray(expected)) {
    const low = expected[0];
    const high = expected[1];
    if (typeof low === "number" && typeof high === "number") return { low, high };
  }
  throw new ConditionError("expected two numbers, low first");
}

function applyNumber(op: ConditionOperator, actual: unknown, expected: ConditionValue): boolean {
  const value = numberOf(actual);
  switch (op) {
    case "equals":
      return value !== null && value === expectedNumber(expected);
    case "not_equals":
      return value === null || value !== expectedNumber(expected);
    case "greater_than":
      return value !== null && value > expectedNumber(expected);
    case "less_than":
      return value !== null && value < expectedNumber(expected);
    case "between": {
      const { low, high } = expectedNumberRange(expected);
      return value !== null && value >= low && value <= high;
    }
    default:
      throw new ConditionError(`'${String(op)}' is not a number operator`);
  }
}

// ─── Dates ───────────────────────────────────────────────────────────

const ISO_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ISO_LOCAL_DATETIME_PATTERN = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?$/;
const ISO_OFFSET_DATETIME_PATTERN =
  /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?([Zz]|[+-]\d{2}:?\d{2})$/;

/** The calendar day of a date-like value in `zone`, or null when the value is not a date. */
function calendarDayOf(value: unknown, zone: string): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : isoDayInZone(value, zone);
  }
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (ISO_DAY_PATTERN.test(text)) {
    // A bare calendar day is already a day; it must not shift through UTC.
    return parseIsoDay(text) === null ? null : text;
  }
  if (ISO_LOCAL_DATETIME_PATTERN.test(text)) {
    // No offset: a wall-clock time in the workspace zone, never the server's zone.
    // Its calendar day is the date part, whatever the zone.
    const hour = Number(text.slice(11, 13));
    const minute = Number(text.slice(14, 16));
    const second = text.length >= 19 ? Number(text.slice(17, 19)) : 0;
    const dayPart = text.slice(0, 10);
    if (hour > 23 || minute > 59 || second > 59 || parseIsoDay(dayPart) === null) return null;
    return dayPart;
  }
  if (ISO_OFFSET_DATETIME_PATTERN.test(text)) {
    const parsed = new Date(text);
    return Number.isNaN(parsed.getTime()) ? null : isoDayInZone(parsed, zone);
  }
  return null;
}

/**
 * The calendar day of an actual value. Null means "no value" (the comparison is
 * false). A value that is present but not an ISO date throws, so the condition
 * is recorded as invalid_condition rather than silently false.
 */
function dayOf(value: unknown, zone: string): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string" && value.trim() === "") return null;
  const day = calendarDayOf(value, zone);
  if (day === null) throw new ConditionError("the value is not an ISO date");
  return day;
}

function expectedDay(expected: ConditionValue): string {
  if (typeof expected === "string" && parseIsoDay(expected) !== null) return expected;
  throw new ConditionError("expected a calendar day, YYYY-MM-DD");
}

function expectedDayRange(expected: ConditionValue): { low: string; high: string } {
  if (Array.isArray(expected)) {
    const low = expected[0];
    const high = expected[1];
    if (typeof low === "string" && typeof high === "string") {
      return { low: expectedDay(low), high: expectedDay(high) };
    }
  }
  throw new ConditionError("expected two calendar days, earliest first");
}

function expectedDays(expected: ConditionValue): number {
  if (typeof expected === "number" && Number.isInteger(expected) && expected >= 0) return expected;
  throw new ConditionError("expected a whole number of days");
}

function applyDate(
  op: ConditionOperator,
  actual: unknown,
  expected: ConditionValue,
  env: EvaluationEnv,
): boolean {
  const day = dayOf(actual, env.timeZone);
  switch (op) {
    case "on":
      return day !== null && day === expectedDay(expected);
    case "before":
      return day !== null && day < expectedDay(expected);
    case "after":
      return day !== null && day > expectedDay(expected);
    case "between": {
      const { low, high } = expectedDayRange(expected);
      return day !== null && day >= low && day <= high;
    }
    case "within_next_days":
    case "within_last_days": {
      const days = expectedDays(expected);
      const actualDay = day === null ? null : parseIsoDay(day);
      if (actualDay === null) return false;
      const today = calendarDayInZone(env.now, env.timeZone);
      const offset = daysBetween(actualDay, today);
      return op === "within_next_days" ? offset >= 0 && offset <= days : offset <= 0 && offset >= -days;
    }
    default:
      throw new ConditionError(`'${String(op)}' is not a date operator`);
  }
}

// ─── Choices, people and lists ───────────────────────────────────────

function applyChoice(op: ConditionOperator, actual: unknown, expected: ConditionValue): boolean {
  const value = textOf(actual);
  switch (op) {
    case "is":
      return value !== null && value === scalarOf(expected);
    case "is_not":
      return value === null || value !== scalarOf(expected);
    case "is_one_of":
      return value !== null && listOfScalars(expected).includes(value);
    case "is_not_one_of":
      return value === null || !listOfScalars(expected).includes(value);
    default:
      throw new ConditionError(`'${String(op)}' is not a choice operator`);
  }
}

function applyList(op: ConditionOperator, actual: unknown, expected: ConditionValue): boolean {
  const items = listValueOf(actual);
  switch (op) {
    case "contains":
    case "includes":
      return items !== null && items.includes(scalarOf(expected));
    case "not_contains":
      return items === null || !items.includes(scalarOf(expected));
    case "contains_any": {
      const wanted = listOfScalars(expected);
      return items !== null && wanted.some((candidate) => items.includes(candidate));
    }
    case "contains_all": {
      const wanted = listOfScalars(expected);
      return items !== null && wanted.every((candidate) => items.includes(candidate));
    }
    default:
      throw new ConditionError(`'${String(op)}' is not a list operator`);
  }
}

function applyBoolean(op: ConditionOperator, actual: unknown): boolean {
  const value = typeof actual === "boolean" ? actual : null;
  switch (op) {
    case "is_true":
      return value === true;
    case "is_false":
      return value === false;
    default:
      throw new ConditionError(`'${String(op)}' is not a boolean operator`);
  }
}

// ─── Save-time checks ────────────────────────────────────────────────

type ValueShape =
  | "none"
  | "text"
  | "pattern"
  | "number"
  | "numberRange"
  | "day"
  | "dayRange"
  | "days"
  | "list";

function valueShape(kind: ConditionFieldKind, op: ConditionOperator): ValueShape {
  if (NO_VALUE_OPERATORS.includes(op)) {
    return "none";
  }
  switch (kind) {
    case "text":
      return op === "matches_pattern" ? "pattern" : "text";
    case "number":
      return op === "between" ? "numberRange" : "number";
    case "date":
    case "datetime":
      if (op === "between") return "dayRange";
      if (op === "within_next_days" || op === "within_last_days") return "days";
      return "day";
    case "choice":
    case "person":
      return op === "is_one_of" || op === "is_not_one_of" ? "list" : "text";
    case "list":
    case "people":
      return op === "contains_any" || op === "contains_all" ? "list" : "text";
    case "boolean":
      return "none";
    case "changed":
      return "text";
  }
}

function checkShape(shape: ValueShape, value: ConditionValue): string | null {
  switch (shape) {
    case "none":
      return null;
    case "text":
      if (typeof value === "number") return null;
      return typeof value === "string" && value.trim() !== "" ? null : "needs a value";
    case "pattern":
      if (typeof value !== "string" || value.trim() === "") return "needs a pattern";
      return value.length > MAX_PATTERN_LENGTH
        ? `a pattern can be at most ${MAX_PATTERN_LENGTH} characters`
        : null;
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? null : "needs a number";
    case "numberRange": {
      if (!Array.isArray(value) || value.length !== 2) return "needs two numbers, low first";
      const low = value[0];
      const high = value[1];
      return typeof low === "number" && typeof high === "number" && low <= high
        ? null
        : "needs two numbers, low first";
    }
    case "day":
      return typeof value === "string" && parseIsoDay(value) !== null
        ? null
        : "needs a calendar day (YYYY-MM-DD)";
    case "dayRange": {
      if (!Array.isArray(value) || value.length !== 2) return "needs two calendar days, earliest first";
      const low = value[0];
      const high = value[1];
      const valid =
        typeof low === "string" &&
        typeof high === "string" &&
        parseIsoDay(low) !== null &&
        parseIsoDay(high) !== null &&
        low <= high;
      return valid ? null : "needs two calendar days (YYYY-MM-DD), earliest first";
    }
    case "days":
      return typeof value === "number" &&
        Number.isInteger(value) &&
        value >= 0 &&
        value <= MAX_DAYS_OFFSET
        ? null
        : `needs a whole number of days, 0 to ${MAX_DAYS_OFFSET}`;
    case "list":
      if (!Array.isArray(value) || value.length === 0) return "needs at least one value";
      return value.length <= MAX_LIST_VALUES ? null : `at most ${MAX_LIST_VALUES} values`;
  }
}

/**
 * The reason a condition cannot be saved for a field of this kind, or null when it can.
 * The save check calls this for every condition, after the schema has passed.
 */
export function conditionProblem(
  kind: ConditionFieldKind,
  op: ConditionOperator,
  value: ConditionValue,
): string | null {
  if (!isOperatorAllowed(kind, op)) {
    return `'${op}' is not an operator for ${kind} fields`;
  }
  return checkShape(valueShape(kind, op), value);
}

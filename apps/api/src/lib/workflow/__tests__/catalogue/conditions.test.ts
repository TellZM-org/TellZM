import { describe, it, expect } from "vitest";
import { workflowV2 } from "@axon/shared-types";

type Kind = workflowV2.ConditionFieldKind;
type Op = workflowV2.ConditionOperator;
type Value = workflowV2.ConditionValue;

const NOW = new Date("2026-12-17T10:00:00Z");

type Case = {
  name: string;
  kind: Kind;
  op: Op;
  actual: unknown;
  expected: Value;
  passed: boolean;
  context?: workflowV2.EvaluationContext;
};

function c(
  name: string,
  kind: Kind,
  op: Op,
  actual: unknown,
  expected: Value,
  passed: boolean,
  context?: workflowV2.EvaluationContext,
): Case {
  return context === undefined
    ? { name, kind, op, actual, expected, passed }
    : { name, kind, op, actual, expected, passed, context };
}

function evaluate(current: Case): boolean {
  const group: workflowV2.ConditionGroup = {
    match: "all",
    items: [{ id: "c1", field: "subject.value", op: current.op, value: current.expected }],
  };
  const context: workflowV2.EvaluationContext = { now: NOW, ...current.context };
  return workflowV2.evaluateGroup(group, () => ({ kind: current.kind, value: current.actual }), context).passed;
}

function dateCases(kind: "date" | "datetime"): Case[] {
  return [
    c("on: same day", kind, "on", "2026-12-16", "2026-12-16", true),
    c("on: other day", kind, "on", "2026-12-16", "2026-12-17", false),
    c("before: earlier day", kind, "before", "2026-12-15", "2026-12-16", true),
    c("after: earlier day", kind, "after", "2026-12-15", "2026-12-16", false),
    c("between: inside the range", kind, "between", "2026-12-15", ["2026-12-01", "2026-12-31"], true),
    c("within_next_days: two days ahead of now, window 3", kind, "within_next_days", "2026-12-19", 3, true),
    c("within_next_days: four days ahead, window 3", kind, "within_next_days", "2026-12-21", 3, false),
    c("within_next_days: a past day", kind, "within_next_days", "2026-12-16", 3, false),
    c("within_last_days: two days ago, window 3", kind, "within_last_days", "2026-12-15", 3, true),
    c("within_last_days: four days ago, window 3", kind, "within_last_days", "2026-12-13", 3, false),
    c("within_last_days: a future day", kind, "within_last_days", "2026-12-18", 3, false),
    c("is_empty: null", kind, "is_empty", null, null, true),
    c("is_not_empty: a day", kind, "is_not_empty", "2026-12-16", null, true),
    c("null is not a date before anything", kind, "before", null, "2026-12-16", false),
    c("a Date object", kind, "on", new Date("2026-12-15T12:00:00Z"), "2026-12-15", true),
    c("an unparseable string never matches", kind, "before", "not a date", "2026-12-16", false),
    c(
      "a date string with an offset is compared in the workspace zone (UTC)",
      kind,
      "on",
      "2026-12-16T23:30:00-05:00",
      "2026-12-17",
      true,
      { timeZone: "UTC" },
    ),
    c(
      "the same instant in New York is still the 16th",
      kind,
      "on",
      "2026-12-16T23:30:00-05:00",
      "2026-12-16",
      true,
      { timeZone: "America/New_York" },
    ),
    c(
      "a UTC instant on the 16th is the 17th in Riyadh",
      kind,
      "on",
      new Date("2026-12-16T23:30:00Z"),
      "2026-12-17",
      true,
      { timeZone: "Asia/Riyadh" },
    ),
    c(
      "and it is still the 16th in UTC",
      kind,
      "on",
      new Date("2026-12-16T23:30:00Z"),
      "2026-12-17",
      false,
      { timeZone: "UTC" },
    ),
  ];
}

const CASES: Case[] = [
  // text
  c("equals ignores case", "text", "equals", "Done", "done", true),
  c("equals: different text", "text", "equals", "todo", "done", false),
  c("equals: null is not the empty text", "text", "equals", null, "", false),
  c("not_equals: null passes", "text", "not_equals", null, "done", true),
  c("not_equals: same text in other case", "text", "not_equals", "a", "A", false),
  c("not_equals: different text", "text", "not_equals", "a", "b", true),
  c("contains ignores case", "text", "contains", "Hello World", "world", true),
  c("contains: missing", "text", "contains", "abc", "z", false),
  c("not_contains: null passes", "text", "not_contains", null, "x", true),
  c("not_contains: present", "text", "not_contains", "abc", "b", false),
  c("starts_with", "text", "starts_with", "Invoice 12", "invoice", true),
  c("ends_with ignores case", "text", "ends_with", "report.PDF", ".pdf", true),
  c("matches_pattern with * and case", "text", "matches_pattern", "Invoice-2026.pdf", "invoice-*.pdf", true),
  c("matches_pattern with ? is one character", "text", "matches_pattern", "abbc", "a?c", false),
  c("matches_pattern never matches null", "text", "matches_pattern", null, "*", false),
  c("is_empty: whitespace only", "text", "is_empty", "   ", null, true),
  c("is_not_empty: text", "text", "is_not_empty", "x", null, true),

  // number
  c("number equals", "number", "equals", 5, 5, true),
  c("number equals: null is not 0", "number", "equals", null, 0, false),
  c("number equals: numeric text", "number", "equals", "5", 5, true),
  c("number not_equals: null passes", "number", "not_equals", null, 0, true),
  c("number greater_than", "number", "greater_than", 7, 5, true),
  c("number greater_than: not greater", "number", "greater_than", 5, 5, false),
  c("number less_than", "number", "less_than", 3, 5, true),
  c("number between: inside", "number", "between", 2, [1, 3], true),
  c("number between: outside", "number", "between", 4, [1, 3], false),
  c("number between: null is not in range", "number", "between", null, [1, 3], false),
  c("number is_empty: null", "number", "is_empty", null, null, true),
  c("number is_not_empty: zero is a value", "number", "is_not_empty", 0, null, true),

  // date and datetime
  ...dateCases("date"),
  ...dateCases("datetime"),

  // choice
  c("choice is", "choice", "is", "done", "done", true),
  c("choice is is exact (not case-folded)", "choice", "is", "Done", "done", false),
  c("choice is_not: null passes", "choice", "is_not", null, "done", true),
  c("choice is_one_of given an array", "choice", "is_one_of", "done", ["todo", "done"], true),
  c("choice is_not_one_of: not listed", "choice", "is_not_one_of", "todo", ["done"], true),
  c("choice is_not_one_of: null passes", "choice", "is_not_one_of", null, ["done"], true),

  // list
  c("list contains", "list", "contains", ["t1", "t2"], "t1", true),
  c("list contains: null is not a list", "list", "contains", null, "t1", false),
  c("list not_contains: null passes", "list", "not_contains", null, "t1", true),
  c("list not_contains: present", "list", "not_contains", ["t1"], "t1", false),
  c("list contains_any: one match", "list", "contains_any", ["t1"], ["x", "t1"], true),
  c("list contains_any: no match", "list", "contains_any", ["t1"], ["x"], false),
  c("list contains_all: all present", "list", "contains_all", ["t1", "t2"], ["t1", "t2"], true),
  c("list contains_all: one missing", "list", "contains_all", ["t1"], ["t1", "t2"], false),

  // person
  c("person is", "person", "is", "u1", "u1", true),
  c("person is_not: null passes", "person", "is_not", null, "u1", true),
  c("person is_one_of", "person", "is_one_of", "u2", ["u1", "u3"], false),
  c("person is_triggering_person: the actor", "person", "is_triggering_person", "u1", null, true, { actorId: "u1" }),
  c("person is_triggering_person: someone else", "person", "is_triggering_person", "u2", null, false, { actorId: "u1" }),
  c("person is_triggering_person: no actor", "person", "is_triggering_person", "u1", null, false),

  // people
  c("people contains", "people", "contains", ["u1", "u2"], "u2", true),
  c("people contains: null", "people", "contains", null, "u2", false),
  c("people contains_any", "people", "contains_any", ["u1"], ["u3", "u1"], true),
  c("people is_not_empty: null", "people", "is_not_empty", null, null, false),

  // boolean
  c("boolean is_true", "boolean", "is_true", true, null, true),
  c("boolean is_true: false", "boolean", "is_true", false, null, false),
  c("boolean is_false", "boolean", "is_false", false, null, true),
  c("boolean is_true: null is not false", "boolean", "is_true", null, null, false),
  c("boolean is_false: null is not false", "boolean", "is_false", null, null, false),
  c("boolean is_empty: null", "boolean", "is_empty", null, null, true),
  c("boolean is_not_empty: false is a value", "boolean", "is_not_empty", false, null, true),

  // changed
  c("changed includes a key", "changed", "includes", ["status", "priority"], "status", true),
  c("changed does not include", "changed", "includes", ["title"], "status", false),
  c("changed: nothing changed", "changed", "includes", null, "status", false),
  c("changed is_empty: no keys", "changed", "is_empty", [], null, true),
  c("changed is_not_empty: a key", "changed", "is_not_empty", ["status"], null, true),

  // is_empty for every kind that has it
  ...(["text", "number", "date", "datetime", "choice", "list", "person", "people"] as Kind[]).flatMap(
    (kind) => [
      c(`${kind} is_empty: null`, kind, "is_empty", null, null, true),
      c(`${kind} is_not_empty: null`, kind, "is_not_empty", null, null, false),
    ],
  ),
];

describe("condition operators by field kind", () => {
  for (const current of CASES) {
    it(`${current.kind} ${current.op}: ${current.name}`, () => {
      expect(evaluate(current)).toBe(current.passed);
    });
  }

  it("has at least one case for every operator of every kind", () => {
    const covered = new Set(CASES.map((current) => `${current.kind}:${current.op}`));
    const missing: string[] = [];
    for (const kind of workflowV2.CONDITION_FIELD_KINDS) {
      for (const op of workflowV2.OPERATORS_BY_KIND[kind]) {
        if (!covered.has(`${kind}:${op}`)) missing.push(`${kind}:${op}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("records an operator the kind does not have as invalid_condition, with a message", () => {
    const outcome = workflowV2.evaluateGroup(
      { match: "all", items: [{ id: "x1", field: "x", op: "greater_than", value: 1 }] },
      () => ({ kind: "text", value: "a" }),
    );
    expect(outcome.passed).toBe(false);
    expect(outcome.results[0]).toMatchObject({ conditionId: "x1", passed: false, reason: "invalid_condition" });
    expect(outcome.results[0]?.message).toContain("not an operator for text");
  });

  it("records a value of the wrong type as invalid_condition rather than guessing", () => {
    const outcome = workflowV2.evaluateGroup(
      { match: "all", items: [{ id: "n1", field: "x", op: "equals", value: "abc" }] },
      () => ({ kind: "number", value: 5 }),
    );
    expect(outcome.results[0]).toMatchObject({ passed: false, reason: "invalid_condition" });
  });
});

describe("groups", () => {
  const leaf = (id: string, field: string, value: Value, op: Op = "equals"): workflowV2.Condition => ({
    id,
    field,
    op,
    value,
  });

  it("all: every item must pass", () => {
    const group: workflowV2.ConditionGroup = {
      match: "all",
      items: [leaf("a", "x.a", "1"), leaf("b", "x.b", "2")],
    };
    const resolve = (path: string): workflowV2.ResolvedValue =>
      path === "x.a" ? { kind: "text", value: "1" } : { kind: "text", value: "3" };
    expect(workflowV2.evaluateGroup(group, resolve).passed).toBe(false);
  });

  it("any: one passing item is enough", () => {
    const group: workflowV2.ConditionGroup = {
      match: "any",
      items: [leaf("a", "x.a", "1"), leaf("b", "x.b", "2")],
    };
    const resolve = (path: string): workflowV2.ResolvedValue =>
      path === "x.a" ? { kind: "text", value: "9" } : { kind: "text", value: "2" };
    expect(workflowV2.evaluateGroup(group, resolve).passed).toBe(true);
  });

  it("nested groups combine with their own match, and every condition is recorded", () => {
    const group: workflowV2.ConditionGroup = {
      match: "all",
      items: [
        { match: "any", items: [leaf("a", "x.a", "nope"), leaf("b", "x.b", "yes")] },
        leaf("c", "x.c", 1, "greater_than"),
      ],
    };
    const values: Record<string, workflowV2.ResolvedValue> = {
      "x.a": { kind: "text", value: "no" },
      "x.b": { kind: "text", value: "yes" },
      "x.c": { kind: "number", value: 2 },
    };
    const outcome = workflowV2.evaluateGroup(group, (path) => values[path] ?? { kind: "text", value: null });
    expect(outcome.passed).toBe(true);
    expect(outcome.results.map((result) => result.conditionId)).toEqual(["a", "b", "c"]);
  });

  it("records expected, actual and passed for each condition", () => {
    const group: workflowV2.ConditionGroup = { match: "all", items: [leaf("p", "task.priority", "high", "is")] };
    const outcome = workflowV2.evaluateGroup(group, () => ({ kind: "choice", value: "low" }));
    expect(outcome.results).toEqual([
      { conditionId: "p", field: "task.priority", op: "is", expected: "high", actual: "low", passed: false },
    ]);
  });

  it("an empty group passes, so a rule without conditions runs", () => {
    expect(workflowV2.evaluateGroup({ match: "all", items: [] }, () => ({ kind: "text", value: null })).passed).toBe(
      true,
    );
    expect(workflowV2.evaluateGroup({ match: "any", items: [] }, () => ({ kind: "text", value: null })).passed).toBe(
      true,
    );
  });
});

describe("group schema", () => {
  const condition = { id: "c", field: "task.status", op: "is_empty", value: null };

  it("accepts three levels of groups", () => {
    const threeLevels = {
      match: "all",
      items: [{ match: "any", items: [{ match: "all", items: [condition] }] }],
    };
    expect(workflowV2.ConditionGroupSchema.safeParse(threeLevels).success).toBe(true);
  });

  it("refuses a fourth level of groups", () => {
    const fourLevels = {
      match: "all",
      items: [{ match: "any", items: [{ match: "all", items: [{ match: "any", items: [condition] }] }] }],
    };
    expect(workflowV2.ConditionGroupSchema.safeParse(fourLevels).success).toBe(false);
  });

  it("refuses an operator that no kind has any more", () => {
    const removed = { ...condition, op: "matches_regex" };
    expect(workflowV2.ConditionSchema.safeParse(removed).success).toBe(false);
  });

  it("refuses an unknown match mode", () => {
    expect(workflowV2.ConditionGroupSchema.safeParse({ match: "or", items: [] }).success).toBe(false);
  });
});

describe("save-time checks", () => {
  it("refuses a pattern over 200 characters and accepts 200", () => {
    expect(workflowV2.conditionProblem("text", "matches_pattern", "a".repeat(201))).not.toBeNull();
    expect(workflowV2.conditionProblem("text", "matches_pattern", "a".repeat(200))).toBeNull();
  });

  it("refuses a range given low first", () => {
    expect(workflowV2.conditionProblem("number", "between", [5, 1])).not.toBeNull();
    expect(workflowV2.conditionProblem("number", "between", [1, 5])).toBeNull();
    expect(workflowV2.conditionProblem("datetime", "between", ["2026-12-01", "2026-11-01"])).not.toBeNull();
  });

  it("refuses a number given as text", () => {
    expect(workflowV2.conditionProblem("number", "greater_than", "5")).not.toBeNull();
  });

  it("refuses a list operator without a list, and an empty list", () => {
    expect(workflowV2.conditionProblem("choice", "is_one_of", [])).not.toBeNull();
    expect(workflowV2.conditionProblem("choice", "is_one_of", "x")).not.toBeNull();
    expect(workflowV2.conditionProblem("choice", "is_one_of", ["x"])).toBeNull();
  });

  it("refuses an impossible calendar day and accepts a real one", () => {
    expect(workflowV2.conditionProblem("date", "on", "2026-02-30")).not.toBeNull();
    expect(workflowV2.conditionProblem("date", "on", "2026-02-28")).toBeNull();
  });

  it("checks the day window of relative date operators", () => {
    expect(workflowV2.conditionProblem("date", "within_next_days", -1)).not.toBeNull();
    expect(workflowV2.conditionProblem("date", "within_next_days", 3)).toBeNull();
    expect(workflowV2.conditionProblem("date", "within_last_days", 4000)).not.toBeNull();
  });

  it("refuses an operator for the wrong kind", () => {
    expect(workflowV2.conditionProblem("text", "greater_than", "x")).toContain("not an operator");
  });

  it("needs no value for operators that take none", () => {
    expect(workflowV2.conditionProblem("boolean", "is_true", null)).toBeNull();
    expect(workflowV2.conditionProblem("person", "is_empty", null)).toBeNull();
  });
});

describe("matchesWildcard", () => {
  it("matches the basic cases", () => {
    expect(workflowV2.matchesWildcard("*", "")).toBe(true);
    expect(workflowV2.matchesWildcard("", "")).toBe(true);
    expect(workflowV2.matchesWildcard("", "a")).toBe(false);
    expect(workflowV2.matchesWildcard("a*c", "abbbc")).toBe(true);
    expect(workflowV2.matchesWildcard("a*c", "abbbd")).toBe(false);
    expect(workflowV2.matchesWildcard("?", "")).toBe(false);
    expect(workflowV2.matchesWildcard("??", "ab")).toBe(true);
    expect(workflowV2.matchesWildcard("*a*b*", "xaybz")).toBe(true);
    expect(workflowV2.matchesWildcard("ABC", "abc")).toBe(true);
    expect(workflowV2.matchesWildcard("a*", "A")).toBe(true);
  });

  it("stays fast on an adversarial 10 kB input (best of five, under 50 ms; the guarantee is the step budget)", () => {
    // Worst case for the single-backtrack matcher: one early star, then 198 letters
    // and a letter the text never has. Each of the ~10k restarts re-reads ~198 characters.
    const pattern = `*${"a".repeat(198)}b`;
    const text = "a".repeat(10_000);
    expect(pattern.length).toBeLessThanOrEqual(200);

    workflowV2.matchesWildcard(pattern, text); // warm up
    let best = Number.POSITIVE_INFINITY;
    for (let run = 0; run < 5; run++) {
      const started = performance.now();
      const matched = workflowV2.matchesWildcard(pattern, text);
      best = Math.min(best, performance.now() - started);
      expect(matched).toBe(false);
    }
    expect(best).toBeLessThan(50);
  });

  it("returns too_slow from matchWildcard for a 200-char adversarial pattern on 100 kB of text", () => {
    const pattern = `*${"a".repeat(198)}b`;
    const text = "a".repeat(100_000);
    expect(pattern.length).toBe(200);
    expect(workflowV2.matchWildcard(pattern, text)).toBe("too_slow");
    expect(workflowV2.matchesWildcard(pattern, text)).toBe(false);
  });

  it("returns match and no_match inside the budget", () => {
    expect(workflowV2.matchWildcard("a*c", "abbbc")).toBe("match");
    expect(workflowV2.matchWildcard("a*c", "abbbd")).toBe("no_match");
  });

  it("honours a caller's smaller budget", () => {
    expect(workflowV2.matchWildcard("a*c", "abbbbbbbbbbc", 3)).toBe("too_slow");
    expect(workflowV2.matchWildcard("a*c", "abbbbbbbbbbc", 1_000)).toBe("match");
  });
});

describe("matches_pattern time limit (FR-014)", () => {
  const adversarialPattern = `*${"a".repeat(198)}b`;

  it("does not pass, and reports pattern_too_slow, when the budget runs out", () => {
    const group: workflowV2.ConditionGroup = {
      match: "all",
      items: [{ id: "slow", field: "task.title", op: "matches_pattern", value: adversarialPattern }],
    };
    const outcome = workflowV2.evaluateGroup(group, () => ({ kind: "text", value: "a".repeat(100_000) }));
    expect(outcome.passed).toBe(false);
    expect(outcome.results).toEqual([
      {
        conditionId: "slow",
        field: "task.title",
        op: "matches_pattern",
        expected: adversarialPattern,
        // Stored actual is capped at 500 characters plus "…" (delta 01b point 4).
        // The 200-character pattern is under the cap, so expected is stored whole.
        actual: `${"a".repeat(500)}…`,
        passed: false,
        reason: "pattern_too_slow",
      },
    ]);
  });

  it("records no reason for an ordinary pattern miss", () => {
    const group: workflowV2.ConditionGroup = {
      match: "all",
      items: [{ id: "miss", field: "task.title", op: "matches_pattern", value: "inv*" }],
    };
    const outcome = workflowV2.evaluateGroup(group, () => ({ kind: "text", value: "receipt" }));
    expect(outcome.results[0]).not.toHaveProperty("reason");
    expect(outcome.results[0]?.passed).toBe(false);
  });
});

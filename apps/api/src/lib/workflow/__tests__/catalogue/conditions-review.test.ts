import { describe, it, expect } from "vitest";
import { workflowV2 } from "@axon/shared-types";

// Cases added after the independent review of brief 01 (delta 01b).

type Kind = workflowV2.ConditionFieldKind;
type Op = workflowV2.ConditionOperator;

function condition(
  id: string,
  field: string,
  op: Op,
  value: workflowV2.ConditionValue = null,
): workflowV2.Condition {
  return { id, field, op, value };
}

function run(
  kind: Kind,
  op: Op,
  actual: unknown,
  expected: workflowV2.ConditionValue,
  context: workflowV2.EvaluationContext = {},
): workflowV2.ConditionResult {
  const outcome = workflowV2.evaluateGroup(
    { match: "all", items: [condition("c1", "subject.value", op, expected)] },
    () => ({ kind, value: actual }),
    { now: new Date("2026-12-17T10:00:00Z"), ...context },
  );
  const first = outcome.results[0];
  if (first === undefined) throw new Error("no result recorded");
  return first;
}

const ADVERSARIAL_PATTERN = `*${"a".repeat(198)}b`;

describe("matchWildcard: literal * and ? in the text", () => {
  it("a pattern star matches a literal star in the text", () => {
    expect(workflowV2.matchWildcard("*", "*abc")).toBe("match");
    expect(workflowV2.matchWildcard("*x", "*y*x")).toBe("match");
    expect(workflowV2.matchWildcard("a*", "a*")).toBe("match");
  });

  it("a pattern question mark matches a literal question mark in the text", () => {
    expect(workflowV2.matchWildcard("ab?", "abc")).toBe("match");
    expect(workflowV2.matchWildcard("a?c", "a?c")).toBe("match");
  });

  it("a literal ? or * in the text is an ordinary character against a letter", () => {
    // matchWildcard(pattern, text): the text's "*" or "?" is ordinary, so "b" does not match it.
    expect(workflowV2.matchWildcard("abc", "ab?")).toBe("no_match");
    expect(workflowV2.matchWildcard("abc", "a*c")).toBe("no_match");
    expect(workflowV2.matchWildcard("abc", "a?c")).toBe("no_match");
  });

  it("a pattern ? matches a literal * in the text", () => {
    expect(workflowV2.matchWildcard("a?c", "a*c")).toBe("match");
  });
});

describe("the step budget is shared by one group tree", () => {
  it("three adversarial conditions on 10 kB: the third runs out, and the total stays within one budget", () => {
    const outcome = workflowV2.evaluateGroup(
      {
        match: "all",
        items: [
          condition("p1", "task.title", "matches_pattern", ADVERSARIAL_PATTERN),
          condition("p2", "task.title", "matches_pattern", ADVERSARIAL_PATTERN),
          condition("p3", "task.title", "matches_pattern", ADVERSARIAL_PATTERN),
        ],
      },
      () => ({ kind: "text", value: "a".repeat(10_000) }),
    );
    expect(outcome.results.map((result) => result.reason)).toEqual([undefined, undefined, "pattern_too_slow"]);
    expect(outcome.patternSteps).toBeLessThanOrEqual(workflowV2.WILDCARD_STEP_BUDGET + 1);
    expect(outcome.passed).toBe(false);
  });

  it("three adversarial conditions on 100 kB: the later ones are too slow without exceeding one budget", () => {
    const outcome = workflowV2.evaluateGroup(
      {
        match: "all",
        items: [
          condition("p1", "task.title", "matches_pattern", ADVERSARIAL_PATTERN),
          condition("p2", "task.title", "matches_pattern", ADVERSARIAL_PATTERN),
          condition("p3", "task.title", "matches_pattern", ADVERSARIAL_PATTERN),
        ],
      },
      () => ({ kind: "text", value: "a".repeat(100_000) }),
    );
    expect(outcome.results.every((result) => result.reason === "pattern_too_slow")).toBe(true);
    expect(outcome.patternSteps).toBeLessThanOrEqual(workflowV2.WILDCARD_STEP_BUDGET + 1);
  });

  it("a fresh group evaluation gets a fresh budget", () => {
    const tree: workflowV2.ConditionGroup = {
      match: "all",
      items: [condition("p1", "task.title", "matches_pattern", "*a*")],
    };
    const first = workflowV2.evaluateGroup(tree, () => ({ kind: "text", value: "abc" }));
    const second = workflowV2.evaluateGroup(tree, () => ({ kind: "text", value: "abc" }));
    expect(first.results[0]?.passed).toBe(true);
    expect(second.results[0]?.passed).toBe(true);
  });
});

describe("a bad condition does not discard the others", () => {
  it("records the bad one as invalid_condition and still evaluates the rest", () => {
    const outcome = workflowV2.evaluateGroup(
      {
        match: "any",
        items: [
          condition("bad", "task.title", "greater_than", 1),
          condition("good", "task.title", "equals", "x"),
        ],
      },
      () => ({ kind: "text", value: "x" }),
    );
    expect(outcome.passed).toBe(true);
    expect(outcome.results).toHaveLength(2);
    expect(outcome.results[0]).toMatchObject({ conditionId: "bad", passed: false, reason: "invalid_condition" });
    expect(outcome.results[1]).toMatchObject({ conditionId: "good", passed: true });
    expect(outcome.results[1]).not.toHaveProperty("reason");
  });
});

describe("stored results are capped", () => {
  it("text is capped at 500 characters with an ellipsis, in actual and expected", () => {
    const long = "x".repeat(1000);
    const outcome = workflowV2.evaluateGroup(
      { match: "all", items: [condition("t", "task.title", "contains", long)] },
      () => ({ kind: "text", value: long }),
    );
    const stored = outcome.results[0];
    expect(stored?.actual).toBe(`${"x".repeat(500)}…`);
    expect(stored?.expected).toBe(`${"x".repeat(500)}…`);
    expect(stored?.passed).toBe(true);
  });

  it("lists keep the first 20 items", () => {
    const items = Array.from({ length: 30 }, (_, index) => `t${index}`);
    const stored = run("list", "contains", items, "t1");
    expect(stored.passed).toBe(true);
    expect(Array.isArray(stored.actual) ? stored.actual.length : -1).toBe(20);
  });

  it("an object is stored as its JSON, capped at 500 characters", () => {
    const stored = run("text", "not_equals", { big: "y".repeat(2000) }, "z");
    expect(typeof stored.actual).toBe("string");
    expect((stored.actual as string).length).toBeLessThanOrEqual(501);
  });
});

describe("date-times without an offset", () => {
  it("are read as wall-clock time in the workspace zone, not the server's zone", () => {
    const zoned = run("datetime", "on", "2026-12-17T10:00:00", "2026-12-17", { timeZone: "Asia/Riyadh" });
    const other = run("datetime", "on", "2026-12-17T10:00:00", "2026-12-17", { timeZone: "America/New_York" });
    expect(zoned.passed).toBe(true);
    expect(other.passed).toBe(true);
    expect(run("datetime", "before", "2026-12-17T10:00:00", "2026-12-18").passed).toBe(true);
  });

  it("an offset is honoured: 10:00 at +05:30 is the 16th in New York", () => {
    const value = "2026-12-17T10:00:00+05:30";
    expect(run("datetime", "on", value, "2026-12-16", { timeZone: "America/New_York" }).passed).toBe(true);
    expect(run("datetime", "on", value, "2026-12-17", { timeZone: "America/New_York" }).passed).toBe(false);
  });

  it("a non-ISO date string is not a date: invalid_condition", () => {
    const stored = run("date", "before", "17 Dec 2026", "2026-12-18");
    expect(stored).toMatchObject({ passed: false, reason: "invalid_condition" });
  });

  it("an impossible time is not a date", () => {
    expect(run("datetime", "on", "2026-12-17T25:00:00", "2026-12-17")).toMatchObject({
      passed: false,
      reason: "invalid_condition",
    });
  });
});

describe("relative date boundaries", () => {
  it("within_next_days: an offset of exactly N passes, N+1 does not", () => {
    expect(run("date", "within_next_days", "2026-12-20", 3).passed).toBe(true);
    expect(run("date", "within_next_days", "2026-12-21", 3).passed).toBe(false);
  });

  it("within_next_days and within_last_days: offset 0 (today) passes both", () => {
    expect(run("date", "within_next_days", "2026-12-17", 3).passed).toBe(true);
    expect(run("date", "within_last_days", "2026-12-17", 3).passed).toBe(true);
  });

  it("within_last_days: an offset of exactly -N passes, -(N+1) does not", () => {
    expect(run("date", "within_last_days", "2026-12-14", 3).passed).toBe(true);
    expect(run("date", "within_last_days", "2026-12-13", 3).passed).toBe(false);
  });

  it("uses today in the zone: at 23:59 UTC it is already the 17th in Riyadh", () => {
    const now = new Date("2026-12-16T23:59:00Z");
    expect(run("date", "within_next_days", "2026-12-17", 0, { now, timeZone: "Asia/Riyadh" }).passed).toBe(true);
    expect(run("date", "within_last_days", "2026-12-16", 0, { now, timeZone: "Asia/Riyadh" }).passed).toBe(false);
    expect(run("date", "within_last_days", "2026-12-16", 1, { now, timeZone: "Asia/Riyadh" }).passed).toBe(true);
    // The same instant in UTC is still the 16th.
    expect(run("date", "within_next_days", "2026-12-17", 0, { now, timeZone: "UTC" }).passed).toBe(false);
  });
});

describe("operator cases the review asked for", () => {
  it("person is_one_of, positive", () => {
    expect(run("person", "is_one_of", "u1", ["u1", "u3"]).passed).toBe(true);
  });

  it("is_empty on an empty list", () => {
    expect(run("list", "is_empty", [], null).passed).toBe(true);
    expect(run("list", "is_not_empty", [], null).passed).toBe(false);
  });

  it("boolean and changed accept is_empty and is_not_empty", () => {
    expect(run("boolean", "is_empty", null, null).passed).toBe(true);
    expect(run("boolean", "is_not_empty", false, null).passed).toBe(true);
    expect(run("changed", "is_empty", [], null).passed).toBe(true);
    expect(run("changed", "is_not_empty", ["status"], null).passed).toBe(true);
  });
});

describe("schema: the inner issue is surfaced with its path", () => {
  it("an unknown operator is reported at items.0.op", () => {
    const result = workflowV2.ConditionGroupSchema.safeParse({
      match: "all",
      items: [{ id: "a", field: "x", op: "bogus", value: null }],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path)).toContainEqual(["items", 0, "op"]);
    }
  });

  it("a nested unknown operator is reported at its full path", () => {
    const result = workflowV2.ConditionGroupSchema.safeParse({
      match: "all",
      items: [{ match: "any", items: [{ id: "a", field: "x", op: "bogus", value: null }] }],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path)).toContainEqual(["items", 0, "items", 0, "op"]);
    }
  });

  it("an operator with no value may omit value (stored as null)", () => {
    const result = workflowV2.ConditionGroupSchema.safeParse({
      match: "all",
      items: [{ id: "a", field: "x", op: "is_empty" }],
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({ match: "all", items: [{ id: "a", field: "x", op: "is_empty", value: null }] });
    }
  });

  it("an operator that needs a value reports the missing value at value", () => {
    const result = workflowV2.ConditionGroupSchema.safeParse({
      match: "all",
      items: [{ id: "a", field: "x", op: "equals" }],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.map((issue) => issue.path)).toContainEqual(["items", 0, "value"]);
    }
  });

  it("refuses a fourth level of groups with a message", () => {
    const result = workflowV2.ConditionGroupSchema.safeParse({
      match: "all",
      items: [{ match: "any", items: [{ match: "all", items: [{ match: "any", items: [] }] }] }],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.message.includes("nest at most 3 levels"))).toBe(true);
    }
  });
});

describe("stored actual never throws", () => {
  it("a BigInt actual is stored as [unserialisable] and the result still records", () => {
    const outcome = workflowV2.evaluateGroup(
      { match: "all", items: [condition("big", "x", "is_not_empty")] },
      () => ({ kind: "text", value: 10n }),
    );
    expect(outcome.results).toHaveLength(1);
    expect(outcome.results[0]?.actual).toBe("[unserialisable]");
  });

  it("a circular object actual is stored as [unserialisable] and the result still records", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const outcome = workflowV2.evaluateGroup(
      { match: "all", items: [condition("loop", "x", "is_not_empty"), condition("after", "x", "is_not_empty")] },
      () => ({ kind: "text", value: circular }),
    );
    expect(outcome.results).toHaveLength(2);
    expect(outcome.results[0]?.actual).toBe("[unserialisable]");
    expect(outcome.results[1]?.actual).toBe("[unserialisable]");
  });
});

describe("group limits", () => {
  it("a tree of 100 conditions is allowed, 101 is not", () => {
    const hundred = Array.from({ length: 100 }, (_, index) => condition(`c${index}`, "x", "is_empty"));
    expect(workflowV2.groupProblems({ match: "all", items: hundred })).toEqual([]);
    const hundredOne = [...hundred, condition("c100", "x", "is_empty")];
    const problems = workflowV2.groupProblems({ match: "all", items: hundredOne });
    expect(problems).toEqual([expect.objectContaining({ problem: expect.stringContaining("at most 100") })]);
  });

  it("counts conditions across all levels of the tree", () => {
    const nested: workflowV2.ConditionGroup = {
      match: "all",
      items: [
        { match: "any", items: Array.from({ length: 60 }, (_, index) => condition(`a${index}`, "x", "is_empty")) },
        { match: "any", items: Array.from({ length: 41 }, (_, index) => condition(`b${index}`, "x", "is_empty")) },
      ],
    };
    expect(workflowV2.groupProblems(nested).some((problem) => problem.problem.includes("found 101"))).toBe(true);
  });

  it("reports a condition id used twice, with the id", () => {
    const problems = workflowV2.groupProblems({
      match: "all",
      items: [condition("dup", "x", "is_empty"), { match: "any", items: [condition("dup", "y", "is_empty")] }],
    });
    expect(problems).toEqual([{ conditionId: "dup", problem: "condition id 'dup' is used more than once" }]);
  });
});

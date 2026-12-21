import { describe, expect, it } from "vitest";
import { workflowV2 } from "@axon/shared-types";

const { RuleInputSchema, RuleTriggerSchema, StepListSchema, nestingExceeds, MAX_CONFIG_DEPTH } = workflowV2;

/** A config nested `levels` containers deep, built without recursion. */
function nested(levels: number): Record<string, unknown> {
  let value: Record<string, unknown> = {};
  for (let level = 1; level < levels; level++) value = { next: value };
  return value;
}

describe("config nesting", () => {
  it("allows the limit and refuses one level more", () => {
    expect(MAX_CONFIG_DEPTH).toBe(20);
    expect(nestingExceeds(nested(MAX_CONFIG_DEPTH), MAX_CONFIG_DEPTH)).toBe(false);
    expect(nestingExceeds(nested(MAX_CONFIG_DEPTH + 1), MAX_CONFIG_DEPTH)).toBe(true);
  });

  it("does not count scalars or flat values", () => {
    expect(nestingExceeds("text", 1)).toBe(false);
    expect(nestingExceeds({ a: 1, b: [1, 2] }, 2)).toBe(false);
  });

  it("refuses a 20,000-level trigger config as one issue, without a RangeError", () => {
    const deep = nested(20_000);
    let result: ReturnType<typeof RuleTriggerSchema.safeParse> | undefined;
    expect(() => {
      result = RuleTriggerSchema.safeParse({ type: "task.created", config: deep });
    }).not.toThrow();
    expect(result?.success).toBe(false);
    if (result !== undefined && !result.success) {
      expect(result.error.issues.map((issue) => issue.message)).toContain(
        `a config may nest at most ${MAX_CONFIG_DEPTH} levels deep`,
      );
    }
  });

  it("accepts a trigger config at the limit", () => {
    expect(RuleTriggerSchema.safeParse({ type: "task.created", config: nested(MAX_CONFIG_DEPTH) }).success).toBe(true);
  });

  it("refuses a 20,000-level action config inside a rule, without a RangeError", () => {
    const steps = [{ id: "s1", kind: "action", type: "task.set_status", config: nested(20_000), stopOnError: true }];
    let stepResult: ReturnType<typeof StepListSchema.safeParse> | undefined;
    expect(() => {
      stepResult = StepListSchema.safeParse(steps);
    }).not.toThrow();
    expect(stepResult?.success).toBe(false);

    const rule = {
      id: "r1",
      trigger: { type: "task.created", config: {} },
      conditions: { match: "all", items: [] },
      steps,
      layout: {},
      isActive: true,
      runOnWorkflowChanges: false,
    };
    let ruleResult: ReturnType<typeof RuleInputSchema.safeParse> | undefined;
    expect(() => {
      ruleResult = RuleInputSchema.safeParse(rule);
    }).not.toThrow();
    expect(ruleResult?.success).toBe(false);
  });
});

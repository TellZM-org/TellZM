import { describe, expect, it } from "vitest";
import { workflowV2 } from "@axon/shared-types";

type Step = workflowV2.Step;

function action(id: string): Step {
  return { id, kind: "action", type: "task.set_priority", config: { priority: "HIGH" }, stopOnError: true };
}

function branch(id: string, then: Step[], otherwise: Step[] = []): Step {
  return { id, kind: "branch", conditions: { match: "all", items: [] }, then, else: otherwise };
}

function actions(count: number, prefix: string): Step[] {
  return Array.from({ length: count }, (_, index) => action(`${prefix}${index}`));
}

/** Branches nested `levels` deep, each with one step inside the innermost. */
function nestedBranches(levels: number): Step[] {
  let inner: Step[] = [action("leaf")];
  for (let level = levels; level >= 1; level--) {
    inner = [branch(`b${level}`, inner)];
  }
  return inner;
}

// A rule holds a list of steps; StepSchema is one step.
const StepList = workflowV2.StepSchema.array();

describe("step schema", () => {
  it("parses an action, a wait and a branch", () => {
    const steps: Step[] = [
      action("a1"),
      { id: "w1", kind: "wait", duration: { amount: 2, unit: "hours" } },
      branch("b1", [action("a2")], [action("a3")]),
    ];
    const parsed = StepList.parse(steps);
    expect(parsed).toEqual(steps);
  });

  it("round-trips a nested branch with conditions through the schema", () => {
    const steps: Step[] = [
      {
        id: "outer",
        kind: "branch",
        conditions: {
          match: "any",
          items: [{ id: "c1", field: "task.status", op: "is", value: "done" }],
        },
        then: [
          {
            id: "inner",
            kind: "branch",
            conditions: { match: "all", items: [{ id: "c2", field: "task.priority", op: "is_one_of", value: ["HIGH", "URGENT"] }] },
            then: [action("a1")],
            else: [{ id: "w1", kind: "wait", duration: { amount: 3, unit: "days" } }],
          },
        ],
        else: [],
      },
    ];
    const once = StepList.parse(steps);
    expect(once).toEqual(steps);
    expect(StepList.parse(JSON.parse(JSON.stringify(once)))).toEqual(steps);
    expect(workflowV2.stepProblems(once)).toEqual([]);
  });

  it("rejects an unknown step kind and an unknown wait unit", () => {
    expect(workflowV2.StepSchema.safeParse({ id: "x", kind: "loop" }).success).toBe(false);
    expect(
      workflowV2.StepSchema.safeParse({ id: "w", kind: "wait", duration: { amount: 1, unit: "weeks" } }).success,
    ).toBe(false);
  });
});

describe("stepProblems", () => {
  it("accepts 50 steps in all", () => {
    expect(workflowV2.stepProblems(actions(50, "a"))).toEqual([]);
  });

  it("counts steps through branches and the branch steps themselves", () => {
    const within = [branch("root", actions(24, "t"), actions(24, "e"))];
    expect(workflowV2.stepProblems(within)).toEqual([]);

    const over = [branch("root", actions(25, "t"), actions(25, "e"))];
    expect(workflowV2.stepProblems(over)).toEqual([
      { stepId: null, problem: "a rule holds at most 50 steps, found 51" },
    ]);
  });

  it("allows branches five levels deep and reports the sixth", () => {
    expect(workflowV2.stepProblems(nestedBranches(5))).toEqual([]);
    expect(workflowV2.stepProblems(nestedBranches(6))).toEqual([
      { stepId: "b6", problem: "branches nest at most 5 levels deep" },
    ]);
  });

  it("reports a step id used twice, including across then and else", () => {
    const steps = [action("same"), branch("b", [action("x")], [action("same")])];
    expect(workflowV2.stepProblems(steps)).toEqual([
      { stepId: "same", problem: "step id 'same' is used more than once" },
    ]);
  });

  it("allows a wait of 30 days and reports 31", () => {
    const thirty: Step[] = [{ id: "w", kind: "wait", duration: { amount: 30, unit: "days" } }];
    expect(workflowV2.stepProblems(thirty)).toEqual([]);

    const thirtyOne: Step[] = [{ id: "w", kind: "wait", duration: { amount: 31, unit: "days" } }];
    expect(workflowV2.stepProblems(thirtyOne)).toEqual([
      { stepId: "w", problem: "a wait can be at most 30 days" },
    ]);
  });

  it("allows 720 hours and reports 721", () => {
    const ok: Step[] = [{ id: "w", kind: "wait", duration: { amount: 720, unit: "hours" } }];
    expect(workflowV2.stepProblems(ok)).toEqual([]);
    const over: Step[] = [{ id: "w", kind: "wait", duration: { amount: 721, unit: "hours" } }];
    expect(workflowV2.stepProblems(over)).toHaveLength(1);
  });

  it("reports a condition id used twice inside a branch against the branch", () => {
    const steps: Step[] = [
      {
        id: "b",
        kind: "branch",
        conditions: {
          match: "all",
          items: [
            { id: "c", field: "task.title", op: "equals", value: "x" },
            { id: "c", field: "task.title", op: "equals", value: "y" },
          ],
        },
        then: [],
        else: [],
      },
    ];
    expect(workflowV2.stepProblems(steps)).toEqual([
      { stepId: "b", problem: "condition id 'c' is used more than once" },
    ]);
  });

  it("keeps the empty group valid, since a rule with no conditions always runs", () => {
    expect(workflowV2.stepProblems([branch("b", [])])).toEqual([]);
  });

  it("reports the reserved step id 'trigger' (the canvas layout key of the trigger)", () => {
    expect(workflowV2.stepProblems([action("trigger")])).toEqual([
      {
        stepId: "trigger",
        problem: "the step id 'trigger' is reserved for the trigger's position on the canvas",
      },
    ]);
  });

  it("walks a 3000-level tree without overflowing the call stack", () => {
    const deep = nestedBranches(3000);
    expect(() => workflowV2.stepProblems(deep)).not.toThrow();
    const problems = workflowV2.stepProblems(deep);
    expect(problems.some((problem) => problem.problem.includes("5 levels"))).toBe(true);
  });
});

describe("stepDepthProblem", () => {
  it("is null for a tree within the limits", () => {
    expect(workflowV2.stepDepthProblem(nestedBranches(5))).toBeNull();
    expect(workflowV2.stepDepthProblem(actions(50, "a"))).toBeNull();
  });

  it("stops at the sixth branch level", () => {
    expect(workflowV2.stepDepthProblem(nestedBranches(6))).toBe("branches nest at most 5 levels deep");
  });

  it("stops past 50 steps in all", () => {
    expect(workflowV2.stepDepthProblem(actions(51, "a"))).toBe("a rule holds at most 50 steps");
    expect(workflowV2.stepDepthProblem([branch("root", actions(25, "t"), actions(25, "e"))])).toBe(
      "a rule holds at most 50 steps",
    );
  });

  it("accepts any input without throwing", () => {
    expect(workflowV2.stepDepthProblem("not a list")).toBeNull();
    expect(workflowV2.stepDepthProblem([null, 3, { kind: "branch" }])).toBeNull();
  });
});

describe("the save-time step check on a 3000-level tree", () => {
  const rule = (steps: unknown) => ({
    trigger: { type: "task.completed", config: {} },
    conditions: { match: "all", items: [] },
    steps,
    layout: {},
    isActive: true,
    runOnWorkflowChanges: false,
  });

  it("refuses the rule with a depth issue and no RangeError", () => {
    const deep = nestedBranches(3000);
    const parse = () => workflowV2.RuleInputSchema.safeParse(rule(deep));
    expect(parse).not.toThrow();
    const result = parse();
    expect(result.success).toBe(false);
    expect(result.success === false && result.error.issues.some((issue) => issue.message.includes("5 levels"))).toBe(
      true,
    );
  });

  it("accepts a tree at the depth limit", () => {
    expect(workflowV2.RuleInputSchema.safeParse(rule(nestedBranches(5))).success).toBe(true);
  });
});

describe("the canvas layout", () => {
  it("holds at most 300 positions", () => {
    const positions = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, index) => [`s${index}`, { x: 0, y: 0 }]));
    expect(workflowV2.LayoutSchema.safeParse(positions(300)).success).toBe(true);
    expect(workflowV2.LayoutSchema.safeParse(positions(301)).success).toBe(false);
  });

  it("holds the trigger's position under the key 'trigger'", () => {
    expect(workflowV2.LayoutSchema.safeParse({ trigger: { x: 1, y: 2 } }).success).toBe(true);
  });
});

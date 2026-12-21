import { describe, expect, it } from "vitest";
import { workflowV2 } from "@axon/shared-types";
import {
  addBranchAfter,
  addStepAfter,
  addStepToArm,
  branchBefore,
  connectStep,
  countSteps,
  deleteStep,
  enclosingBranch,
  newAction,
  newBranch,
  newRule,
  setStepStopOnError,
  type CanvasModel,
  type Step,
} from "../model";

// Delta 14a, points 3, 5 and 9: the limits the model enforces, the stop-on-error default, and
// the two cases where an edit must come back as the same model object.

function modelWith(steps: Step[], layout: Record<string, { x: number; y: number }> = {}): CanvasModel {
  return { rules: [{ ...newRule("r1"), steps, layout }] };
}

/** A branch nested `levels` deep: b1 holds b2 in its true path, and so on. The leaf sits in b<levels>'s true path. */
function chain(levels: number): Step[] {
  let inner: Step[] = [{ ...newAction("task.set_status"), id: "leaf" }];
  for (let level = levels; level >= 1; level--) {
    inner = [{ ...newBranch(), id: `b${level}`, then: inner, else: [] }];
  }
  return inner;
}

function actions(count: number): Step[] {
  return Array.from({ length: count }, (_, index) => ({ ...newAction("task.set_status"), id: `s${index}` }));
}

describe("stop on error (FR-016)", () => {
  it("a new action does not stop the rule when it fails", () => {
    expect(newAction("task.set_status").stopOnError).toBe(false);
  });

  it("turns the switch on and off, and returns the same model when nothing changes", () => {
    const model = modelWith([{ ...newAction("task.set_status"), id: "a1" }]);
    const on = setStepStopOnError(model, "r1", "a1", true);
    expect(on.rules[0]?.steps[0]).toMatchObject({ stopOnError: true });
    expect(setStepStopOnError(model, "r1", "a1", false)).toBe(model);
  });
});

describe("step limits (point 3)", () => {
  it("refuses a step beyond 50 steps in the rule, and allows the 50th", () => {
    const full = modelWith(actions(50));
    expect(addStepAfter(full, "r1", "s0", newAction())).toBe(full);

    const almost = modelWith(actions(49));
    expect(countSteps(almost.rules[0]?.steps ?? [])).toBe(49);
    expect(addStepAfter(almost, "r1", "s0", newAction())).not.toBe(almost);
  });

  it("counts the steps inside branch arms toward the 50", () => {
    const steps: Step[] = [{ ...newBranch(), id: "b", then: actions(25), else: actions(24) }];
    const model = modelWith(steps);
    expect(countSteps(steps)).toBe(50);
    expect(addStepAfter(model, "r1", "b", newAction())).toBe(model);
  });

  it("refuses a branch at depth 6, and allows one at depth 5", () => {
    const model = modelWith(chain(5));
    expect(addBranchAfter(model, "r1", "b5")).not.toBe(model);
    expect(addBranchAfter(model, "r1", "leaf")).toBe(model);
  });

  it("refuses a branch added into an arm at depth 6, and an action there is allowed", () => {
    const model = modelWith(chain(5));
    expect(addStepToArm(model, "r1", "b5", "else", newBranch())).toBe(model);
    expect(addStepToArm(model, "r1", "b5", "else", newAction())).not.toBe(model);
  });
});

describe("deleting a branch (point 9)", () => {
  it("removes the layout positions of the branch and of every step inside it", () => {
    const layout = { b1: { x: 0, y: 0 }, b2: { x: 1, y: 0 }, leaf: { x: 2, y: 0 }, trigger: { x: 0, y: 0 } };
    const model = modelWith(chain(2), layout);
    const after = deleteStep(model, "r1", "b1");
    expect(after.rules[0]?.steps).toEqual([]);
    expect(Object.keys(after.rules[0]?.layout ?? {})).toEqual(["trigger"]);
  });
});

describe("connecting a step that is already there (point 9)", () => {
  it("returns the same model when the first step is already first", () => {
    const model = modelWith([
      { ...newAction("task.set_status"), id: "a1" },
      { ...newAction("task.set_status"), id: "a2" },
    ]);
    expect(connectStep(model, "r1", { kind: "root" }, "a1")).toBe(model);
  });

  it("returns the same model when the step already follows the anchor", () => {
    const model = modelWith([
      { ...newAction("task.set_status"), id: "a1" },
      { ...newAction("task.set_status"), id: "a2" },
    ]);
    expect(connectStep(model, "r1", { kind: "next", stepId: "a1" }, "a2")).toBe(model);
  });
});

describe("branch lookups for the outline's re-parenting actions", () => {
  const steps: Step[] = [
    { ...newBranch(), id: "b", then: [{ ...newAction(), id: "x" }], else: [] },
    { ...newAction(), id: "y" },
  ];

  it("finds the branch directly before a step", () => {
    expect(branchBefore(steps, "y")?.id).toBe("b");
    expect(branchBefore(steps, "b")).toBeNull();
  });

  it("finds the branch whose arm holds a step, and none for a root step", () => {
    expect(enclosingBranch(steps, "x")?.id).toBe("b");
    expect(enclosingBranch(steps, "y")).toBeNull();
  });

  it("exposes the workflow limits the guards use", () => {
    expect(workflowV2.MAX_STEPS_PER_RULE).toBe(50);
    expect(workflowV2.MAX_BRANCH_DEPTH).toBe(5);
  });
});

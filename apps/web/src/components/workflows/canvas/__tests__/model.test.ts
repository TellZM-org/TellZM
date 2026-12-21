import { describe, expect, it } from "vitest";
import type { CanvasModel, Step } from "../model";
import {
  addBranchAfter,
  addRule,
  addStepAfter,
  addStepToArm,
  connectStep,
  deleteRule,
  deleteStep,
  moveStep,
  newAction,
  newBranch,
  newRule,
  newWait,
  setActionType,
  setConditions,
  setRuleActive,
  setRuleChaining,
  setStepConfig,
  setTrigger,
} from "../model";

// The editing helpers of the canvas model (T050). Both the canvas and the outline call these,
// so each one is checked here on its own: the result, the ids that stay stable, and the
// model it was given, which must not change.

function modelWith(steps: Step[], id = "r1"): CanvasModel {
  return { rules: [{ ...newRule(id), steps }] };
}

function kindsOf(model: CanvasModel, ruleKey = "r1"): string[] {
  const rule = model.rules.find((item) => item.id === ruleKey);
  return (rule?.steps ?? []).map((step) => step.kind);
}

function idsOf(steps: Step[]): string[] {
  return steps.map((step) => step.id);
}

describe("addStepAfter and addBranchAfter", () => {
  it("adds at the head when the anchor is the trigger", () => {
    const first = newAction("task.set_status");
    const model = modelWith([first]);
    const added = newWait();
    const next = addStepAfter(model, "r1", "trigger", added);
    expect(idsOf(next.rules[0]?.steps ?? [])).toEqual([added.id, first.id]);
  });

  it("adds right after the named step, and keeps the other ids", () => {
    const a = newAction("task.set_status");
    const b = newWait();
    const model = modelWith([a, b]);
    const added = newAction("email.send");
    const next = addStepAfter(model, "r1", a.id, added);
    expect(idsOf(next.rules[0]?.steps ?? [])).toEqual([a.id, added.id, b.id]);
  });

  it("returns the same model when the anchor is not in the rule", () => {
    const model = modelWith([newAction()]);
    expect(addStepAfter(model, "r1", "missing", newAction())).toBe(model);
  });

  it("adds a branch with empty arms after the step", () => {
    const a = newAction("task.set_status");
    const model = modelWith([a]);
    const next = addBranchAfter(model, "r1", a.id);
    const added = next.rules[0]?.steps[1];
    expect(added?.kind).toBe("branch");
    expect(added?.kind === "branch" ? [added.then, added.else] : null).toEqual([[], []]);
  });
});

describe("addStepToArm", () => {
  it("appends to one arm of a branch", () => {
    const branch = newBranch();
    const model = modelWith([branch]);
    const step = newAction("email.send");
    const next = addStepToArm(model, "r1", branch.id, "else", step);
    const host = next.rules[0]?.steps[0];
    expect(host?.kind === "branch" ? idsOf(host.else) : []).toEqual([step.id]);
    expect(host?.kind === "branch" ? host.then : null).toEqual([]);
  });
});

describe("moveStep", () => {
  it("moves a step up and down inside its list", () => {
    const a = newAction();
    const b = newWait();
    const c = newAction();
    const model = modelWith([a, b, c]);
    expect(idsOf(moveStep(model, "r1", b.id, "up").rules[0]?.steps ?? [])).toEqual([b.id, a.id, c.id]);
    expect(idsOf(moveStep(model, "r1", b.id, "down").rules[0]?.steps ?? [])).toEqual([a.id, c.id, b.id]);
  });

  it("refuses to move past the end of the list", () => {
    const a = newAction();
    const model = modelWith([a, newWait()]);
    expect(moveStep(model, "r1", a.id, "up")).toBe(model);
  });

  it("never moves a step across a branch arm boundary", () => {
    const inner = newAction("email.send");
    const branch = { ...newBranch(), then: [inner] };
    const model = modelWith([newWait(), branch]);
    // The first step of the true path cannot move up into the rule's list.
    expect(moveStep(model, "r1", inner.id, "up")).toBe(model);
  });
});

describe("deleteStep", () => {
  it("deletes a branch together with its arms", () => {
    const before = newAction("task.set_status");
    const inArm = newAction("email.send");
    const branch = { ...newBranch(), then: [inArm], else: [newWait()] };
    const after = newAction("notification.send");
    const model = modelWith([before, branch, after]);
    const next = deleteStep(model, "r1", branch.id);
    expect(idsOf(next.rules[0]?.steps ?? [])).toEqual([before.id, after.id]);
  });

  it("removes the step's layout position", () => {
    const a = newAction();
    const model: CanvasModel = { rules: [{ ...newRule("r1"), steps: [a], layout: { [a.id]: { x: 1, y: 2 } } }] };
    expect(deleteStep(model, "r1", a.id).rules[0]?.layout).toEqual({});
  });
});

describe("step configuration", () => {
  it("sets an action's config", () => {
    const a = newAction("task.set_status");
    const next = setStepConfig(modelWith([a]), "r1", a.id, { status: "done" });
    expect(next.rules[0]?.steps[0]).toMatchObject({ config: { status: "done" } });
  });

  it("starts an action's settings again when its type changes", () => {
    const a = { ...newAction("task.set_status"), config: { status: "done" } };
    const next = setActionType(modelWith([a]), "r1", a.id, "task.set_priority");
    expect(next.rules[0]?.steps[0]).toMatchObject({ type: "task.set_priority", config: {} });
  });

  it("does nothing when the type is the same", () => {
    const a = newAction("task.set_status");
    const model = modelWith([a]);
    expect(setActionType(model, "r1", a.id, "task.set_status")).toBe(model);
  });

  it("sets the conditions of a branch and of the rule", () => {
    const branch = newBranch();
    const group = { match: "any" as const, items: [] };
    const model = modelWith([branch]);
    expect(setConditions(model, "r1", group, branch.id).rules[0]?.steps[0]).toMatchObject({ conditions: group });
    expect(setConditions(model, "r1", group).rules[0]?.conditions).toEqual(group);
  });
});

describe("rules", () => {
  it("adds a rule that starts turned off", () => {
    const model: CanvasModel = { rules: [] };
    const next = addRule(model, newRule("new"));
    expect(next.rules[0]).toMatchObject({ id: "new", isActive: false, runOnWorkflowChanges: false });
  });

  it("refuses a rule beyond the limit", () => {
    const full: CanvasModel = { rules: Array.from({ length: 25 }, (_, index) => newRule(`r${index}`)) };
    expect(addRule(full, newRule("extra"))).toBe(full);
  });

  it("deletes a rule by its key", () => {
    const model: CanvasModel = { rules: [newRule("a"), newRule("b")] };
    expect(deleteRule(model, "a").rules.map((rule) => rule.id)).toEqual(["b"]);
  });

  it("turns a rule on and off, and turns chaining on and off", () => {
    const model = modelWith([]);
    expect(setRuleActive(model, "r1", true).rules[0]?.isActive).toBe(true);
    expect(setRuleActive(model, "r1", false)).toBe(model);
    expect(setRuleChaining(model, "r1", true).rules[0]?.runOnWorkflowChanges).toBe(true);
  });

  it("sets the trigger", () => {
    const next = setTrigger(modelWith([]), "r1", { type: "task.completed", config: {} });
    expect(next.rules[0]?.trigger.type).toBe("task.completed");
  });
});

describe("connectStep", () => {
  it("makes a step the first of a branch's true path", () => {
    const branch = newBranch();
    const target = newAction("email.send");
    const model = modelWith([branch, target]);
    const next = connectStep(model, "r1", { kind: "arm", stepId: branch.id, arm: "then" }, target.id);
    expect(kindsOf(next)).toEqual(["branch"]);
    const host = next.rules[0]?.steps[0];
    expect(host?.kind === "branch" ? idsOf(host.then) : []).toEqual([target.id]);
  });

  it("moves a step after another, taking its arms with it", () => {
    const a = newAction();
    const branch = { ...newBranch(), then: [newWait()] };
    const b = newAction();
    const model = modelWith([a, branch, b]);
    const next = connectStep(model, "r1", { kind: "next", stepId: b.id }, branch.id);
    expect(idsOf(next.rules[0]?.steps ?? [])).toEqual([a.id, b.id, branch.id]);
    const moved = next.rules[0]?.steps[2];
    expect(moved?.kind === "branch" ? moved.then.length : 0).toBe(1);
  });

  it("refuses to put a step under itself", () => {
    const branch = { ...newBranch(), then: [newAction()] };
    const model = modelWith([branch]);
    const inner = branch.then[0];
    expect(inner).toBeDefined();
    if (inner === undefined) return;
    expect(connectStep(model, "r1", { kind: "next", stepId: inner.id }, branch.id)).toBe(model);
  });

  it("refuses a move that would nest branches past the limit", () => {
    // Four branches wrap the bottom step, which therefore sits at depth 5. A branch placed
    // after it would be at depth 5 with a branch inside, one level past the limit.
    const bottom = newAction();
    let outer: Step = bottom;
    for (let level = 0; level < 4; level++) outer = { ...newBranch(), then: [outer] };
    const target = { ...newBranch(), then: [{ ...newBranch(), then: [newAction()] }] };
    const model = modelWith([outer, target]);
    expect(connectStep(model, "r1", { kind: "next", stepId: bottom.id }, target.id)).toBe(model);
  });
});

describe("immutability", () => {
  it("leaves the model it was given unchanged", () => {
    const a = newAction("task.set_status");
    const model = modelWith([a]);
    const snapshot = JSON.stringify(model);
    addStepAfter(model, "r1", a.id, newWait());
    setStepConfig(model, "r1", a.id, { status: "done" });
    deleteStep(model, "r1", a.id);
    expect(JSON.stringify(model)).toBe(snapshot);
  });
});

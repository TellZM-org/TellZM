import { describe, expect, it } from "vitest";
import type { EditableRuleView, RuleView, WorkflowDetailView } from "../../../../hooks/useWorkflow";
import type { CanvasModel } from "../../canvas/model";
import {
  conditionsNotFitting,
  currentVersionOf,
  mapRefusal,
  modelOf,
  parseRefusal,
  rebaseDraft,
  renameRules,
  renamesOf,
  ruleInputOf,
  triggerChanges,
  withRuleActive,
  type Draft,
} from "../draft";

const ACTIVE_RULE: EditableRuleView = {
  id: "r1",
  needsConversion: false,
  trigger: { type: "task.created", config: {} },
  conditions: { match: "all", items: [] },
  steps: [{ id: "s1", kind: "action", type: "task.set_status", config: { status: "archived" }, stopOnError: true }],
  layout: { s1: { x: 0, y: 0 } },
  isActive: true,
  runOnWorkflowChanges: false,
  pausedReason: null,
  consecutiveFailures: 0,
  nextRunAt: null,
  summary: "When a task is created",
};

const OLD_RULE: RuleView = {
  id: "r9",
  needsConversion: true,
  isActive: false,
  pausedReason: null,
  consecutiveFailures: 0,
  nextRunAt: null,
  summary: "Saved before the workflow rebuild. Read-only until it is converted.",
};

const PAGE_RULE: EditableRuleView = {
  ...ACTIVE_RULE,
  id: "r2",
  trigger: { type: "page.published", config: {} },
  steps: [],
};

function detailWith(rules: RuleView[]): WorkflowDetailView {
  return {
    id: "wf-1",
    name: "Weekly",
    description: null,
    projectId: null,
    isActive: true,
    version: 3,
    owner: null,
    lastEditedBy: null,
    lastEditedAt: null,
    rules,
    waitingAddresses: [],
    approval: { state: "not_needed", elevatedSteps: [] },
    permissions: { canEdit: true, canDelete: true, canApprove: false, canChangeOwner: true },
  };
}

describe("modelOf", () => {
  it("draws every converted rule and leaves out the one saved before the rebuild", () => {
    const model = modelOf(detailWith([ACTIVE_RULE, OLD_RULE]));
    expect(model.rules.map((rule) => rule.id)).toEqual(["r1"]);
  });

  it("keeps only the fields a save takes, so the status fields never go back to the server", () => {
    const [rule] = modelOf(detailWith([ACTIVE_RULE])).rules;
    expect(Object.keys(rule ?? {}).sort()).toEqual(
      ["conditions", "id", "isActive", "layout", "runOnWorkflowChanges", "steps", "trigger"].sort(),
    );
  });
});

describe("parseRefusal", () => {
  it("reads the rule, step, field and problem of a refusal", () => {
    expect(parseRefusal({ ruleIndex: 0, stepId: "s1", field: "status", problem: "not a status of this project" })).toEqual({
      ruleIndex: 0,
      stepId: "s1",
      field: "status",
      problem: "not a status of this project",
    });
  });

  it("reads anything it does not recognise as missing", () => {
    expect(parseRefusal(undefined)).toEqual({ ruleIndex: null, stepId: null, field: null, problem: null });
    expect(parseRefusal({ ruleIndex: "zero", field: 3 })).toEqual({ ruleIndex: null, stepId: null, field: null, problem: null });
  });
});

describe("mapRefusal, routed by the server's field (definition.service.ts)", () => {
  const model: CanvasModel = { rules: [ACTIVE_RULE, PAGE_RULE] };

  it("puts a refused status on the named step's config key, and selects that step (T048)", () => {
    // An action's config key: `status`, with the step's id.
    const mapped = mapRefusal({ ruleIndex: 0, stepId: "s1", field: "status", problem: "not a status of this project" }, model);
    expect(mapped.problems).toEqual({ "step:r1:s1#status": "not a status of this project" });
    expect(mapped.target).toEqual({ kind: "step", ruleKey: "r1", stepId: "s1" });
  });

  it("puts a step's type refusal on the step", () => {
    const mapped = mapRefusal({ ruleIndex: 0, stepId: "s1", field: "type", problem: "'x' is not an action" }, model);
    expect(mapped.problems).toEqual({ "step:r1:s1#type": "'x' is not an action" });
    expect(mapped.target).toEqual({ kind: "step", ruleKey: "r1", stepId: "s1" });
  });

  it("puts a branch's condition field path on the branch step, when there is a step id", () => {
    const mapped = mapRefusal({ ruleIndex: 0, stepId: "b1", field: "task.status", problem: "not offered" }, model);
    expect(mapped.problems).toEqual({ "step:r1:b1#task.status": "not offered" });
    expect(mapped.target).toEqual({ kind: "step", ruleKey: "r1", stepId: "b1" });
  });

  it("puts a rule-level condition field path on the conditions, when there is no step id", () => {
    const mapped = mapRefusal({ ruleIndex: 0, stepId: null, field: "task.status", problem: "this trigger does not offer this field for conditions" }, model);
    expect(mapped.problems).toEqual({ "conditions:r1#task.status": "this trigger does not offer this field for conditions" });
    expect(mapped.target).toEqual({ kind: "conditions", ruleKey: "r1" });
  });

  it("puts the rule's conditions as a whole on the conditions", () => {
    const mapped = mapRefusal({ ruleIndex: 0, stepId: null, field: "conditions", problem: "too deep" }, model);
    expect(mapped.problems).toEqual({ "conditions:r1#conditions": "too deep" });
    expect(mapped.target).toEqual({ kind: "conditions", ruleKey: "r1" });
  });

  it("puts a trigger config refusal (trigger.config) on the trigger", () => {
    const mapped = mapRefusal({ ruleIndex: 0, stepId: null, field: "trigger.config", problem: "is not valid" }, model);
    expect(mapped.problems).toEqual({ "trigger:r1#trigger.config": "is not valid" });
    expect(mapped.target).toEqual({ kind: "trigger", ruleKey: "r1" });
  });

  it("puts a key the trigger configures (a page for a page trigger) on the trigger", () => {
    const mapped = mapRefusal({ ruleIndex: 1, stepId: null, field: "pageId", problem: "the page is not in this workspace" }, model);
    expect(mapped.problems).toEqual({ "trigger:r2#pageId": "the page is not in this workspace" });
    expect(mapped.target).toEqual({ kind: "trigger", ruleKey: "r2" });
  });

  it("puts a rule-level key the router does not know (isActive, name, runOnWorkflowChanges) on the trigger, the rule's header (point 3)", () => {
    for (const field of ["isActive", "name", "runOnWorkflowChanges"]) {
      const mapped = mapRefusal({ ruleIndex: 0, stepId: null, field, problem: "is not valid" }, model);
      expect(mapped.problems).toEqual({ [`trigger:r1#${field}`]: "is not valid" });
      expect(mapped.target).toEqual({ kind: "trigger", ruleKey: "r1" });
    }
  });

  it("puts a conditions.* path from a rule-level condition issue on the conditions", () => {
    const mapped = mapRefusal({ ruleIndex: 0, stepId: null, field: "conditions.items.0.op", problem: "not a valid operator" }, model);
    expect(mapped.problems).toEqual({ "conditions:r1#conditions.items.0.op": "not a valid operator" });
    expect(mapped.target).toEqual({ kind: "conditions", ruleKey: "r1" });
  });

  it("lands nowhere on the canvas for a field that names no node (the rule's steps, its id, the workflow's project)", () => {
    expect(mapRefusal({ ruleIndex: 0, stepId: null, field: "steps", problem: "too many" }, model)).toEqual({ problems: {}, target: null });
    expect(mapRefusal({ ruleIndex: 0, stepId: null, field: "id", problem: "used by another rule" }, model)).toEqual({ problems: {}, target: null });
    expect(mapRefusal({ ruleIndex: null, stepId: null, field: "projectId", problem: "no such project" }, model)).toEqual({ problems: {}, target: null });
  });

  it("lands nowhere when the rule index names no rule of the model", () => {
    expect(mapRefusal({ ruleIndex: 4, stepId: "s1", field: "status", problem: "x" }, model)).toEqual({ problems: {}, target: null });
  });
});

describe("the draft against the server's answers", () => {
  it("renames a rule the server stored under another id, by position", () => {
    const sent = [ruleInputOf({ ...ACTIVE_RULE, id: "client-1" })];
    const renames = renamesOf(sent, [{ ...ACTIVE_RULE, id: "srv-1" }]);
    expect(renames.get("client-1")).toBe("srv-1");
    const renamed = renameRules({ rules: sent }, renames);
    expect(renamed.rules[0]?.id).toBe("srv-1");
  });

  it("changes nothing when the server kept every id", () => {
    expect(renamesOf([ruleInputOf(ACTIVE_RULE)], [ACTIVE_RULE]).size).toBe(0);
  });

  it("rebases the draft when the only change since its base is the person's own switch", () => {
    const draft: Draft = { baseVersion: 3, name: "Weekly", description: "", model: { rules: [{ ...ACTIVE_RULE, isActive: false }] } };
    const rebased = rebaseDraft(draft, 4, (model) => withRuleActive(model, "r1", true));
    expect(rebased.baseVersion).toBe(4);
    expect(rebased.model.rules[0]?.isActive).toBe(true);
  });

  it("keeps the draft as it was when someone else changed the workflow too (the version moved by two)", () => {
    const draft: Draft = { baseVersion: 3, name: "Weekly", description: "", model: { rules: [ACTIVE_RULE] } };
    expect(rebaseDraft(draft, 5, (model) => model)).toBe(draft);
  });

  it("reads the version a 409 says the workflow is at", () => {
    expect(currentVersionOf({ currentVersion: 7 })).toBe(7);
    expect(currentVersionOf(undefined)).toBeNull();
  });
});

describe("a trigger change and the conditions it leaves behind", () => {
  it("finds the rule whose trigger type changed", () => {
    const before: CanvasModel = { rules: [ACTIVE_RULE] };
    const after: CanvasModel = { rules: [{ ...ACTIVE_RULE, trigger: { type: "page.published", config: {} } }] };
    expect(triggerChanges(before, after).map((change) => change.ruleId)).toEqual(["r1"]);
  });

  it("counts the conditions the new trigger does not offer, and keeps the ones it does", () => {
    const rule = {
      ...ACTIVE_RULE,
      trigger: { type: "page.published" as const, config: {} },
      conditions: {
        match: "all" as const,
        items: [{ id: "c1", field: "task.status", op: "equals" as const, value: "done" }],
      },
    };
    const fit = conditionsNotFitting(rule);
    expect(fit.removed).toBe(1);
    expect(fit.cleaned.conditions.items).toEqual([]);
  });

  it("reports nothing to remove when every condition still fits", () => {
    expect(conditionsNotFitting(ACTIVE_RULE).removed).toBe(0);
  });

  it("counts and removes the conditions of a branch step the new trigger does not offer (point 4)", () => {
    const rule: EditableRuleView = {
      ...ACTIVE_RULE,
      trigger: { type: "page.published", config: {} },
      steps: [
        {
          id: "b1",
          kind: "branch",
          conditions: { match: "all", items: [{ id: "c1", field: "task.status", op: "equals", value: "done" }] },
          then: [],
          else: [],
        },
      ],
    };
    const fit = conditionsNotFitting(rule);
    expect(fit.removed).toBe(1);
    const branch = fit.cleaned.steps[0];
    if (branch?.kind !== "branch") throw new Error("the branch step is kept");
    expect(branch.conditions.items).toEqual([]);
    expect(fit.cleaned.conditions.items).toEqual([]);
  });

  it("counts a branch nested inside another branch's true path", () => {
    const inner = {
      id: "b2",
      kind: "branch" as const,
      conditions: { match: "all" as const, items: [{ id: "c2", field: "task.status", op: "equals" as const, value: "done" }] },
      then: [],
      else: [],
    };
    const outer = { id: "b1", kind: "branch" as const, conditions: { match: "all" as const, items: [] }, then: [inner], else: [] };
    const fit = conditionsNotFitting({ ...ACTIVE_RULE, trigger: { type: "page.published" as const, config: {} }, steps: [outer] });
    expect(fit.removed).toBe(1);
  });

  it("counts nothing across a branch whose conditions all still fit", () => {
    const rule: EditableRuleView = {
      ...ACTIVE_RULE,
      steps: [{ id: "b1", kind: "branch", conditions: { match: "all", items: [] }, then: [], else: [] }],
    };
    expect(conditionsNotFitting(rule).removed).toBe(0);
  });
});

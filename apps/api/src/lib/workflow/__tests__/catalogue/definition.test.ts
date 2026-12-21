import { describe, expect, it } from "vitest";
import { workflowV2 } from "@axon/shared-types";

type RuleInput = workflowV2.RuleInput;

function rule(overrides: Partial<RuleInput> = {}): RuleInput {
  return {
    trigger: { type: "task.status_changed", config: { toStatus: "done" } },
    conditions: { match: "all", items: [{ id: "c1", field: "task.priority", op: "is", value: "HIGH" }] },
    steps: [
      {
        id: "s1",
        kind: "action",
        type: "task.set_priority",
        config: { priority: "HIGH", note: "urgent" },
        stopOnError: true,
      },
    ],
    layout: { s1: { x: 10, y: 20 } },
    isActive: true,
    runOnWorkflowChanges: false,
    ...overrides,
  };
}

const OWNER = "user_owner";

describe("canonicalDefinitionForHash", () => {
  it("ignores the layout", () => {
    const moved = rule({ layout: { s1: { x: 400, y: -90 }, trigger: { x: 0, y: 0 } } });
    expect(workflowV2.canonicalDefinitionForHash({ projectId: "p1", ownerId: OWNER, rules: [rule()] })).toBe(
      workflowV2.canonicalDefinitionForHash({ projectId: "p1", ownerId: OWNER, rules: [moved] }),
    );
  });

  it("ignores rule ids", () => {
    expect(workflowV2.canonicalDefinitionForHash({ projectId: null, ownerId: OWNER, rules: [rule({ id: "r1" })] })).toBe(
      workflowV2.canonicalDefinitionForHash({ projectId: null, ownerId: OWNER, rules: [rule({ id: "r2" })] }),
    );
  });

  it("is the same whatever order the object keys were written in", () => {
    const reordered = rule({
      trigger: { config: { toStatus: "done" }, type: "task.status_changed" },
      steps: [
        {
          stopOnError: true,
          config: { note: "urgent", priority: "HIGH" },
          type: "task.set_priority",
          kind: "action",
          id: "s1",
        },
      ],
      conditions: { items: [{ value: "HIGH", op: "is", field: "task.priority", id: "c1" }], match: "all" },
    });
    expect(workflowV2.canonicalDefinitionForHash({ projectId: "p1", ownerId: OWNER, rules: [rule()] })).toBe(
      workflowV2.canonicalDefinitionForHash({ projectId: "p1", ownerId: OWNER, rules: [reordered] }),
    );
  });

  it("differs when a step config changes", () => {
    const changed = rule({
      steps: [{ id: "s1", kind: "action", type: "task.set_priority", config: { priority: "LOW", note: "urgent" }, stopOnError: true }],
    });
    expect(workflowV2.canonicalDefinitionForHash({ projectId: null, ownerId: OWNER, rules: [rule()] })).not.toBe(
      workflowV2.canonicalDefinitionForHash({ projectId: null, ownerId: OWNER, rules: [changed] }),
    );
  });

  it("differs when the rules are reordered, since the order of rules is part of the definition", () => {
    const first = rule();
    const second = rule({ trigger: { type: "task.completed", config: {} } });
    expect(workflowV2.canonicalDefinitionForHash({ projectId: null, ownerId: OWNER, rules: [first, second] })).not.toBe(
      workflowV2.canonicalDefinitionForHash({ projectId: null, ownerId: OWNER, rules: [second, first] }),
    );
  });

  it("differs when the on/off state or run-on-changes flag changes", () => {
    const base = workflowV2.canonicalDefinitionForHash({ projectId: null, ownerId: OWNER, rules: [rule()] });
    expect(
      workflowV2.canonicalDefinitionForHash({ projectId: null, ownerId: OWNER, rules: [rule({ isActive: false })] }),
    ).not.toBe(base);
    expect(
      workflowV2.canonicalDefinitionForHash({ projectId: null, ownerId: OWNER, rules: [rule({ runOnWorkflowChanges: true })] }),
    ).not.toBe(base);
  });

  it("differs by owner and by project", () => {
    const base = workflowV2.canonicalDefinitionForHash({ projectId: "p1", ownerId: OWNER, rules: [rule()] });
    expect(workflowV2.canonicalDefinitionForHash({ projectId: "p1", ownerId: "someone_else", rules: [rule()] })).not.toBe(base);
    expect(workflowV2.canonicalDefinitionForHash({ projectId: "p2", ownerId: OWNER, rules: [rule()] })).not.toBe(base);
  });

  it("treats a missing project as null", () => {
    expect(workflowV2.canonicalDefinitionForHash({ projectId: undefined, ownerId: OWNER, rules: [rule()] })).toBe(
      workflowV2.canonicalDefinitionForHash({ projectId: null, ownerId: OWNER, rules: [rule()] }),
    );
  });

  it("keeps a key named __proto__ as an ordinary key", () => {
    const withValue = (value: number): RuleInput => {
      // JSON.parse makes `__proto__` an own property, the way user input arrives.
      const config: Record<string, unknown> = JSON.parse(`{"__proto__": ${value}}`);
      return rule({ trigger: { type: "task.completed", config } });
    };
    const one = workflowV2.canonicalDefinitionForHash({ projectId: null, ownerId: OWNER, rules: [withValue(1)] });
    const two = workflowV2.canonicalDefinitionForHash({ projectId: null, ownerId: OWNER, rules: [withValue(2)] });
    expect(one).toContain('"__proto__":1');
    expect(one).not.toBe(two);
  });
});

describe("WorkflowDefinitionSaveSchema", () => {
  const save = { version: 1, name: "Triage", rules: [rule()] };

  it("accepts a save of one rule", () => {
    expect(workflowV2.WorkflowDefinitionSaveSchema.safeParse(save).success).toBe(true);
  });

  it("refuses more than 25 rules", () => {
    const rules = Array.from({ length: 26 }, () => rule());
    expect(workflowV2.WorkflowDefinitionSaveSchema.safeParse({ ...save, rules }).success).toBe(false);
  });

  it("refuses a blank name", () => {
    expect(workflowV2.WorkflowDefinitionSaveSchema.safeParse({ ...save, name: "   " }).success).toBe(false);
  });

  it("refuses a trigger type outside the catalogue", () => {
    const bad = { ...save, rules: [{ ...rule(), trigger: { type: "integration.event_received", config: {} } }] };
    expect(workflowV2.WorkflowDefinitionSaveSchema.safeParse(bad).success).toBe(false);
  });
});

/**
 * convertV1Rule (spec 080, T026): one fixture per old shape in
 * docs/audits/2026-12-17-workflows-gap-analysis.md. Pure: no database.
 */
import { describe, it, expect } from "vitest";
import { workflowV2 } from "@axon/shared-types";
import { convertV1Rule, type LegacyRuleFields } from "../convert-v1.js";

const base = (overrides: Partial<LegacyRuleFields> = {}): LegacyRuleFields => ({
  trigger: { type: "task.created", config: {} },
  conditions: [],
  conditionLogic: "AND",
  actions: [],
  ...overrides,
});

/** The converted rule; fails the test with the reason when the rule is refused. */
function converted(old: LegacyRuleFields): workflowV2.RuleInput {
  const result = convertV1Rule(old);
  if (!result.ok) throw new Error(`expected a conversion, got: ${result.reason}`);
  return result.rule;
}

/** The reason a rule is refused; fails the test when it converts. */
function refused(old: LegacyRuleFields): string {
  const result = convertV1Rule(old);
  if (result.ok) throw new Error("expected a refusal, got a converted rule");
  return result.reason;
}

describe("convertV1Rule: the production shape", () => {
  it("converts a task.created rule with no conditions and no actions (the three stored rules)", () => {
    const rule = converted(base());
    expect(rule.trigger.type).toBe("task.created");
    expect(rule.conditions).toEqual({ match: "all", items: [] });
    expect(rule.steps).toEqual([]);
    expect(rule.layout).toEqual({});
    expect(rule.isActive).toBe(true);
    expect(rule.runOnWorkflowChanges).toBe(false);
  });

  it("converts a task.assigned rule with no conditions and no actions", () => {
    const rule = converted(base({ trigger: { type: "task.assigned", config: {} } }));
    expect(rule.trigger).toEqual({ type: "task.assigned", config: {} });
    expect(rule.steps).toEqual([]);
  });
});

describe("convertV1Rule: action field renames", () => {
  it("maps a canvas status, priority and assignee written as `value`", () => {
    const rule = converted(
      base({
        actions: [
          { type: "task.set_status", config: { value: "done" } },
          { type: "task.set_priority", config: { value: "high" } },
          { type: "task.set_assignee", config: { value: "user_1" } },
        ],
      }),
    );
    expect(rule.steps).toEqual([
      expect.objectContaining({ kind: "action", type: "task.set_status", config: { status: "done" }, stopOnError: false }),
      expect.objectContaining({ kind: "action", type: "task.set_priority", config: { priority: "HIGH" } }),
      expect.objectContaining({
        kind: "action",
        type: "task.set_assignee",
        config: { to: { kind: "user", userId: "user_1" } },
      }),
    ]);
  });

  it("maps a list-view assignee written as assignTo and userId", () => {
    const rule = converted(
      base({
        actions: [
          { type: "task.set_assignee", config: { assignTo: "user", userId: "user_2" } },
          { type: "task.set_assignee", config: { assignTo: "creator" } },
        ],
      }),
    );
    expect(rule.steps[0]).toMatchObject({ config: { to: { kind: "user", userId: "user_2" } } });
    expect(rule.steps[1]).toMatchObject({ config: { to: { kind: "creator" } } });
  });

  it("refuses an assignment to the current assignee, which has no equivalent", () => {
    expect(refused(base({ actions: [{ type: "task.set_assignee", config: { to: "assignee" } }] }))).toContain(
      "current assignee",
    );
  });

  it("maps a notification's `to` to recipients and its message to the title", () => {
    const rule = converted(
      base({ actions: [{ type: "notification.send", config: { to: "assignee", message: "Hi" } }] }),
    );
    expect(rule.steps[0]).toMatchObject({
      type: "notification.send",
      config: { recipients: [{ kind: "assignee" }], title: "Hi" },
    });
  });

  it("refuses an email with no recipient, because the old editors never asked for one", () => {
    expect(refused(base({ actions: [{ type: "email.send", config: { subject: "s", body: "b" } }] }))).toContain(
      "choose the recipients",
    );
  });
});

describe("convertV1Rule: sections and webhooks", () => {
  it("refuses a section named only by its name", () => {
    expect(
      refused(base({ actions: [{ type: "task.move_section", config: { sectionName: "Doing", projectId: "p1" } }] })),
    ).toContain("cannot be resolved");
  });

  it("converts a section given by id, with its project", () => {
    const rule = converted(
      base({ actions: [{ type: "task.move_section", config: { projectId: "p1", sectionId: "s1" } }] }),
    );
    expect(rule.steps[0]).toMatchObject({ type: "task.move_section", config: { projectId: "p1", sectionId: "s1" } });
  });

  it("refuses a webhook given a web address instead of an outbound endpoint", () => {
    expect(refused(base({ actions: [{ type: "webhook.deliver", config: { url: "https://example.com" } }] }))).toContain(
      "choose an outbound endpoint",
    );
  });

  it("converts a webhook that names an endpoint", () => {
    const rule = converted(base({ actions: [{ type: "webhook.deliver", config: { endpointId: "ep_1" } }] }));
    expect(rule.steps[0]).toMatchObject({ type: "webhook.deliver", config: { endpointId: "ep_1" } });
  });
});

describe("convertV1Rule: branches", () => {
  it("maps the Rules view's shape (thenActions, elseActions, one condition object)", () => {
    const rule = converted(
      base({
        actions: [
          {
            type: "conditional_branch",
            condition: { field: "status", operator: "equals", value: "done" },
            thenActions: [{ type: "task.set_priority", config: { value: "high" } }],
            elseActions: [],
          },
        ],
      }),
    );
    expect(rule.steps[0]).toMatchObject({
      kind: "branch",
      conditions: { match: "all", items: [{ field: "task.status", op: "is", value: "done" }] },
      then: [expect.objectContaining({ kind: "action", type: "task.set_priority", config: { priority: "HIGH" } })],
      else: [],
    });
  });

  it("maps the schema's shape (ifTrue, ifFalse, a list of conditions with is-one-of)", () => {
    const rule = converted(
      base({
        actions: [
          {
            type: "conditional_branch",
            conditions: [{ field: "priority", operator: "is_in", value: "HIGH, URGENT" }],
            ifTrue: [{ type: "task.set_status", config: { status: "blocked" } }],
            ifFalse: [],
          },
        ],
      }),
    );
    expect(rule.steps[0]).toMatchObject({
      kind: "branch",
      conditions: { items: [{ field: "task.priority", op: "is_one_of", value: ["HIGH", "URGENT"] }] },
      then: [expect.objectContaining({ type: "task.set_status" })],
      else: [],
    });
  });
});

describe("convertV1Rule: conditions", () => {
  const twoConditions = [
    { field: "status", operator: "equals", value: "done" },
    { field: "priority", operator: "equals", value: "HIGH" },
  ];

  it("AND becomes a group that matches all, and OR one that matches any", () => {
    expect(converted(base({ conditions: twoConditions, conditionLogic: "AND" })).conditions).toMatchObject({
      match: "all",
    });
    expect(converted(base({ conditions: twoConditions, conditionLogic: "OR" })).conditions).toMatchObject({
      match: "any",
    });
  });

  it("a custom expression becomes nested groups", () => {
    const rule = converted(
      base({
        conditions: [...twoConditions, { field: "title", operator: "contains", value: "x" }],
        conditionLogic: "(1 AND 2) OR 3",
      }),
    );
    expect(rule.conditions).toMatchObject({
      match: "any",
      items: [
        { match: "all", items: [{ field: "task.status" }, { field: "task.priority" }] },
        { field: "task.title", op: "contains", value: "x" },
      ],
    });
  });

  it("refuses an expression that names a condition that does not exist", () => {
    expect(refused(base({ conditions: twoConditions, conditionLogic: "1 AND 5" }))).toContain("does not exist");
  });

  it("maps a bare field to its task path and the operator to the kind's own", () => {
    const rule = converted(base({ conditions: [{ field: "status", operator: "not_equals", value: "done" }] }));
    expect(rule.conditions).toMatchObject({ items: [{ field: "task.status", op: "is_not", value: "done" }] });
  });

  it("maps the date editor's after and before to the date operators", () => {
    const rule = converted(
      base({
        conditions: [
          { field: "dueDate", operator: "greater_than", value: "2026-12-01" },
          { field: "dueDate", operator: "less_than", value: "2026-12-31" },
        ],
      }),
    );
    expect(rule.conditions).toMatchObject({
      items: [
        { field: "task.dueDate", op: "after", value: "2026-12-01" },
        { field: "task.dueDate", op: "before", value: "2026-12-31" },
      ],
    });
  });

  it("refuses a regular-expression condition", () => {
    expect(refused(base({ conditions: [{ field: "title", operator: "matches_regex", value: "^a" }] }))).toContain(
      "regular-expression conditions are not supported",
    );
  });

  it("refuses a field the trigger does not offer", () => {
    expect(
      refused(
        base({
          trigger: { type: "schedule", config: { frequency: "daily", time: "09:00", timeZone: "UTC" } },
          conditions: [{ field: "status", operator: "equals", value: "done" }],
        }),
      ),
    ).toContain("is not a field this trigger offers");
  });
});

describe("convertV1Rule: triggers", () => {
  it("maps section.task_entered to task.entered_section", () => {
    const rule = converted(
      base({ trigger: { type: "section.task_entered", config: { projectId: "p1", sectionId: "s1" } } }),
    );
    expect(rule.trigger).toEqual({ type: "task.entered_section", config: { projectId: "p1", sectionId: "s1" } });
  });

  it("maps task.due_date_approaching to task.due_soon, its daysAhead to days", () => {
    const rule = converted(base({ trigger: { type: "task.due_date_approaching", config: { daysAhead: 2 } } }));
    expect(rule.trigger).toEqual({ type: "task.due_soon", config: { days: 2 } });
  });

  it("maps a schedule.cron whose settings already read as a schedule", () => {
    const rule = converted(
      base({ trigger: { type: "schedule.cron", config: { frequency: "daily", time: "09:00", timeZone: "UTC" } } }),
    );
    expect(rule.trigger.type).toBe("schedule");
  });

  it("refuses a schedule.cron with a cron expression", () => {
    expect(refused(base({ trigger: { type: "schedule.cron", config: { cron: "0 9 * * *" } } }))).toContain(
      "cron schedule cannot be converted",
    );
  });

  it("refuses integration.event_received, which was removed", () => {
    expect(refused(base({ trigger: { type: "integration.event_received", config: {} } }))).toContain("removed");
  });

  it("refuses integration.push, which was removed", () => {
    expect(refused(base({ actions: [{ type: "integration.push", config: {} }] }))).toContain("removed");
  });
});

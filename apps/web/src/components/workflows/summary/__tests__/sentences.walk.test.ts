import { describe, expect, it } from "vitest";
import { ruleSentence } from "../sentences";
import type { RuleInput } from "../../canvas/model";

// UAT walk W1 (080 walk round UI-D2, SC-002): the whole rule reads in plain words, with names for its ids.
describe("the W1 rule in plain words", () => {
  const rule: RuleInput = {
    trigger: { type: "task.status_changed", config: { fromStatus: "in_review", toStatus: "done" } },
    conditions: {
      match: "all",
      items: [
        { id: "c1", field: "task.projectId", op: "is", value: "p1" },
        { id: "c2", field: "task.priority", op: "is", value: "HIGH" },
      ],
    },
    steps: [
      { id: "s1", kind: "action", type: "notification.send", config: { recipients: [{ kind: "creator" }], title: "Shipped: {{task.title}}" }, stopOnError: false },
      { id: "s2", kind: "action", type: "task.move_section", config: { projectId: "p1", sectionId: "sec1" }, stopOnError: false },
    ],
    layout: {},
    isActive: true,
    runOnWorkflowChanges: false,
  };
  const names = {
    project: (id: string) => (id === "p1" ? "Website" : undefined),
    section: (id: string) => (id === "sec1" ? "Shipped" : undefined),
  };

  it("names the statuses, the conditions, the placeholder and the section", () => {
    expect(ruleSentence(rule, names)).toBe(
      "When a task's status changes from In review to Done, if the project is Website and the priority is High, then notify the creator “Shipped: ‹task title›”, then move the task to Shipped.",
    );
  });

  it("keeps neutral words for ids it cannot name", () => {
    expect(ruleSentence(rule)).toContain("then move the task to a section.");
    expect(ruleSentence(rule)).toContain("if the project is a project and");
  });
});

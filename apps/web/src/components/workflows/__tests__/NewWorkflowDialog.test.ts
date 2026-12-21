import { describe, expect, it } from "vitest";
import type { WorkflowRecipeView } from "../../../hooks/useWorkflowRecipes";
import { missingRequiredInputs } from "../NewWorkflowDialog";
import { REASON_MAX, reasonProblem } from "../approvals/RejectApprovalDialog";

const RECIPE: WorkflowRecipeView = {
  key: "overdue-digest",
  name: "Overdue digest",
  description: "Send the team a list of late tasks.",
  inputs: [
    { key: "project", label: "Project", kind: "text", required: true },
    { key: "channel", label: "Channel", kind: "text", required: false },
  ],
};

describe("missingRequiredInputs", () => {
  it("names each required input that has no value, and nothing else", () => {
    expect(missingRequiredInputs(RECIPE, {})).toEqual({ project: "Project is needed." });
    expect(missingRequiredInputs(RECIPE, { project: "" })).toEqual({ project: "Project is needed." });
    expect(missingRequiredInputs(RECIPE, { project: "p-1" })).toEqual({});
  });

  it("leaves an optional input alone", () => {
    expect(missingRequiredInputs(RECIPE, { project: "p-1", channel: "" })).toEqual({});
  });
});

describe("reasonProblem (a rejection reason is 1 to 500 characters)", () => {
  it("refuses a blank reason", () => {
    expect(reasonProblem("")).not.toBeNull();
    expect(reasonProblem("   ")).not.toBeNull();
  });

  it("accepts a reason of 1 to 500 characters once trimmed", () => {
    expect(reasonProblem("x")).toBeNull();
    expect(reasonProblem(`  ${"x".repeat(REASON_MAX)}  `)).toBeNull();
  });

  it("refuses a reason over 500 characters", () => {
    expect(reasonProblem("x".repeat(REASON_MAX + 1))).toContain("501 characters");
  });
});

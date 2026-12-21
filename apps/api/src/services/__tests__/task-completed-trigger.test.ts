/**
 * The workflow trigger `task.completed` (spec 080, decision on "completed"): a
 * status is complete when it is done or completed, in any case, and the change
 * must move the task into that state. Kept out of the catalogue tests, which are
 * outside this change's file set.
 */
import { describe, it, expect } from "vitest";
import { workflowV2 } from "@axon/shared-types";

const completed = workflowV2.TRIGGERS["task.completed"];

function event(after: string, before?: string): workflowV2.WorkflowEvent {
  return {
    eventId: "e1",
    type: "task.completed",
    workspaceId: "ws1",
    actorId: null,
    item: { kind: "task", id: "t1" },
    after: { status: after },
    ...(before === undefined ? {} : { before: { status: before } }),
    data: {},
  };
}

describe("task.completed trigger", () => {
  it.each([
    ["done", "in_review"],
    ["completed", "in_review"],
    ["DONE", "todo"],
    ["Completed", "todo"],
  ])("fires when the status becomes %s from %s", (after, before) => {
    expect(completed.matches({}, event(after, before))).toBe(true);
  });

  it("fires with no before state when the new status is complete", () => {
    expect(completed.matches({}, event("completed"))).toBe(true);
  });

  it("does not fire when the status moves between two completed values", () => {
    expect(completed.matches({}, event("completed", "done"))).toBe(false);
    expect(completed.matches({}, event("done", "COMPLETED"))).toBe(false);
  });

  it("does not fire when the new status is not complete", () => {
    expect(completed.matches({}, event("in_review", "done"))).toBe(false);
  });
});

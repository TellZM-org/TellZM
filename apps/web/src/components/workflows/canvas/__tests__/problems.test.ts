import { describe, expect, it } from "vitest";
import { newAction, newRule, type CanvasModel } from "../model";
import { problemFor, toCanvas } from "../serialize";

// Delta 14a, point 1: the server reports a field's problem under `<nodeId>#<field>`. A node shows
// that problem too, so a bad setting marks the step that holds it.

function modelWithStep(): CanvasModel {
  return { rules: [{ ...newRule("r1"), steps: [{ ...newAction("task.set_status"), id: "s1" }] }] };
}

function problemOf(model: CanvasModel, problems: Record<string, string>, nodeId: string): string | undefined {
  return toCanvas(model, problems).nodes.find((node) => node.id === nodeId)?.data.problem;
}

describe("problems on a node", () => {
  it("shows a field problem on the step that holds the field", () => {
    expect(problemOf(modelWithStep(), { "step:r1:s1#status": "Pick a status" }, "step:r1:s1")).toBe("Pick a status");
  });

  it("shows a problem keyed by the node id itself", () => {
    expect(problemOf(modelWithStep(), { "step:r1:s1": "This step is not valid" }, "step:r1:s1")).toBe("This step is not valid");
  });

  it("prefers the node's own problem over a field problem", () => {
    const problems = { "step:r1:s1#status": "Pick a status", "step:r1:s1": "This step is not valid" };
    expect(problemFor(problems, "step:r1:s1")).toBe("This step is not valid");
  });

  it("does not match another node whose id only starts the same way", () => {
    expect(problemOf(modelWithStep(), { "step:r1:s10#status": "Other step" }, "step:r1:s1")).toBeUndefined();
  });

  it("shows nothing when there is no problem", () => {
    expect(problemOf(modelWithStep(), {}, "step:r1:s1")).toBeUndefined();
  });
});

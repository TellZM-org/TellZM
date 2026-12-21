import { describe, it, expect } from "vitest";
import { chainStoppedOf } from "../run.service.js";

// The chain notes a step stores (T087) read back for the run history (RunStepResult.chainStopped).
describe("chainStoppedOf (T087)", () => {
  it("reads each stored note as the workflow name and reason the run history shows", () => {
    const details = {
      taskId: "t1",
      chainStopped: [
        { ruleId: "r1", workflowName: "Chained workflow", reason: "depth" },
        { ruleId: "r2", workflowName: "Loop workflow", reason: "loop" },
      ],
    };

    expect(chainStoppedOf(details)).toEqual([
      { workflowName: "Chained workflow", reason: "depth" },
      { workflowName: "Loop workflow", reason: "loop" },
    ]);
  });

  it("a step with no chain note has none", () => {
    expect(chainStoppedOf({ taskId: "t1" })).toEqual([]);
    expect(chainStoppedOf(null)).toEqual([]);
  });

  it("drops a note that does not read as one", () => {
    const details = {
      chainStopped: [
        { workflowName: "Good", reason: "loop" },
        { workflowName: "Unknown reason", reason: "time" },
        { reason: "depth" },
        "not a record",
      ],
    };

    expect(chainStoppedOf(details)).toEqual([{ workflowName: "Good", reason: "loop" }]);
  });
});

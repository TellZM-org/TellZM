import { describe, expect, it } from "vitest";
import { reconcileTerminalMarkers } from "../editor/terminal-markers";
import type { SpecEdge, SpecNode } from "../editor/FormProcessEditor";

describe("reconcileTerminalMarkers", () => {
  it("clears terminal on a node with a forward edge out and marks leaves", () => {
    const nodes: SpecNode[] = [
      { ref: "a", formId: "f1", label: "A", ownerResolver: { type: "user", userId: "u" }, isTerminal: true },
      { ref: "b", formId: "f2", label: "B", ownerResolver: { type: "user", userId: "u" }, isTerminal: false },
    ];
    const edges: SpecEdge[] = [
      { fromRef: "a", toRef: "b", kind: "forward", trigger: "on_submit" },
    ];
    const next = reconcileTerminalMarkers(nodes, edges);
    expect(next.find((n) => n.ref === "a")?.isTerminal).toBe(false);
    expect(next.find((n) => n.ref === "b")?.isTerminal).toBe(true);
  });
});

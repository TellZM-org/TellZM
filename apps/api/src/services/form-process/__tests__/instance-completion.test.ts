import { describe, expect, it } from "vitest";
import type { NodeState } from "@axon/shared-types";
import { isProcessFinished } from "../instance-completion.js";

/** `"a>b a>c"` with the marked ends and the state of each stage. */
function finished(arrows: string, marked: string[], states: Record<string, NodeState["status"]>): boolean {
  const edges = arrows.split(" ").filter(Boolean).map((a) => {
    const [fromRef, toRef] = a.split(">") as [string, string];
    return { fromRef, toRef, kind: "forward" as const };
  });
  return isProcessFinished(
    Object.keys(states).map((ref) => ({ ref, isTerminal: marked.includes(ref) })),
    edges,
    Object.entries(states).map(([ref, status]) => ({ ref, status })),
  );
}

describe("a process is finished", () => {
  it("when its last stage is done, not when the first one is marked as the end", () => {
    expect(finished("a>b", ["a", "b"], { a: "completed", b: "active" })).toBe(false);
    expect(finished("a>b", ["a"], { a: "completed", b: "completed" })).toBe(true);
  });

  it("when the branch that was taken is done, although the other one never opened", () => {
    expect(finished("a>b a>c", ["b", "c"], { a: "completed", b: "completed", c: "pending" })).toBe(true);
    expect(finished("a>b a>c", ["b", "c"], { a: "completed", b: "completed", c: "active" })).toBe(false);
    expect(finished("a>b a>c", ["b", "c"], { a: "completed", b: "completed", c: "blocked" })).toBe(false);
  });

  it("when one of two ways reached the common end", () => {
    expect(finished("a>b a>c b>d c>d", ["d"], { a: "completed", b: "completed", c: "active", d: "completed" })).toBe(true);
    expect(finished("a>b a>c b>d c>d", ["d"], { a: "completed", b: "completed", c: "active", d: "active" })).toBe(false);
  });

  it("at a marked stage after which nothing opened, or when the end is skipped", () => {
    expect(finished("a>b", ["a"], { a: "completed", b: "pending" })).toBe(true);
    expect(finished("a>b", ["b"], { a: "completed", b: "skipped" })).toBe(true);
    expect(finished("a>b b>c", ["c"], { a: "completed", b: "completed", c: "pending" })).toBe(false);
  });
});

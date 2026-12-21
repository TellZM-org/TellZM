import { describe, expect, it } from "vitest";
import type { TriggerFilterTree } from "@axon/shared-types";
import { evaluateFilterTree } from "../filter-tree-eval.js";

describe("evaluateFilterTree", () => {
  it("returns true for null/undefined tree (no filter = match all)", () => {
    expect(evaluateFilterTree(null, { anything: 1 })).toBe(true);
    expect(evaluateFilterTree(undefined, { anything: 1 })).toBe(true);
  });

  describe("leaf conditions", () => {
    const data = {
      projectId: "p-123",
      assignee: { id: "u-alice", name: "Alice" },
      priority: 3,
      tags: ["urgent", "blocked"],
      dueDate: "2026-06-12",
    };

    it("= matches when values are equal", () => {
      const tree: TriggerFilterTree = { field: "projectId", op: "=", value: "p-123" };
      expect(evaluateFilterTree(tree, data)).toBe(true);
    });

    it("= returns false when values differ", () => {
      const tree: TriggerFilterTree = { field: "projectId", op: "=", value: "p-999" };
      expect(evaluateFilterTree(tree, data)).toBe(false);
    });

    it("resolves nested field paths", () => {
      const tree: TriggerFilterTree = { field: "assignee.id", op: "=", value: "u-alice" };
      expect(evaluateFilterTree(tree, data)).toBe(true);
    });

    it("returns false when path is missing", () => {
      const tree: TriggerFilterTree = { field: "nonexistent.deep", op: "=", value: "x" };
      expect(evaluateFilterTree(tree, data)).toBe(false);
    });

    it("numeric > comparison", () => {
      expect(evaluateFilterTree({ field: "priority", op: ">", value: 2 }, data)).toBe(true);
      expect(evaluateFilterTree({ field: "priority", op: ">", value: 5 }, data)).toBe(false);
    });

    it("in matches when field value is in the array", () => {
      const tree: TriggerFilterTree = { field: "projectId", op: "in", value: ["p-123", "p-456"] };
      expect(evaluateFilterTree(tree, data)).toBe(true);
    });

    it("contains matches when array field contains the value", () => {
      const tree: TriggerFilterTree = { field: "tags", op: "contains", value: "urgent" };
      expect(evaluateFilterTree(tree, data)).toBe(true);
      expect(evaluateFilterTree({ field: "tags", op: "contains", value: "stale" }, data)).toBe(false);
    });
  });

  describe("groups", () => {
    const data = { projectId: "p-123", status: "todo" };

    it("AND group: all conditions must match", () => {
      const tree: TriggerFilterTree = {
        combinator: "AND",
        conditions: [
          { field: "projectId", op: "=", value: "p-123" },
          { field: "status", op: "=", value: "todo" },
        ],
      };
      expect(evaluateFilterTree(tree, data)).toBe(true);
    });

    it("AND group: fails when any condition fails", () => {
      const tree: TriggerFilterTree = {
        combinator: "AND",
        conditions: [
          { field: "projectId", op: "=", value: "p-123" },
          { field: "status", op: "=", value: "done" },
        ],
      };
      expect(evaluateFilterTree(tree, data)).toBe(false);
    });

    it("OR group: any condition matching is enough", () => {
      const tree: TriggerFilterTree = {
        combinator: "OR",
        conditions: [
          { field: "projectId", op: "=", value: "p-999" },
          { field: "status", op: "=", value: "todo" },
        ],
      };
      expect(evaluateFilterTree(tree, data)).toBe(true);
    });

    it("nested AND + OR + leaf", () => {
      const tree: TriggerFilterTree = {
        combinator: "AND",
        conditions: [
          { field: "projectId", op: "in", value: ["p-123", "p-456"] },
          {
            combinator: "OR",
            conditions: [
              { field: "status", op: "=", value: "todo" },
              { field: "status", op: "=", value: "in_progress" },
            ],
          },
        ],
      };
      expect(evaluateFilterTree(tree, data)).toBe(true);
    });
  });
});

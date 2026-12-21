import { describe, it, expect } from "vitest";
import type { BaseField, FilterTree } from "@axon/shared-types";
import { compileFilterForCustom } from "../filter.js";

function field(id: string, type: BaseField["type"]): BaseField {
  return {
    id,
    tableId: "t1",
    name: id,
    type,
    config: { type } as BaseField["config"],
    position: 0,
    isPrimary: false,
    deletedAt: null,
  };
}

describe("compileFilterForCustom — assignee (user) filter", () => {
  it("is_any_of on a user field matches the nested userId path", () => {
    const fields = [field("asg", "user")];
    const tree: FilterTree = {
      op: "and",
      children: [{ fieldId: "asg", op: "is_any_of", value: ["u1", "u2"] }],
    };
    const { prismaWhere } = compileFilterForCustom(tree, fields);
    expect(prismaWhere).toEqual({
      AND: [
        {
          OR: [
            { values: { path: ["asg", "userId"], equals: "u1" } },
            { values: { path: ["asg", "userId"], equals: "u2" } },
          ],
        },
      ],
    });
  });

  it("is on a user field matches a single userId", () => {
    const { prismaWhere } = compileFilterForCustom(
      { op: "and", children: [{ fieldId: "asg", op: "is", value: "u1" }] },
      [field("asg", "user")],
    );
    expect(prismaWhere).toEqual({ AND: [{ values: { path: ["asg", "userId"], equals: "u1" } }] });
  });
});

describe("compileFilterForCustom — is_none_of (negated) filter", () => {
  it("select is_none_of excludes the values but keeps empty rows", () => {
    const { prismaWhere } = compileFilterForCustom(
      { op: "and", children: [{ fieldId: "st", op: "is_none_of", value: ["done", "cancelled"] }] },
      [field("st", "select")],
    );
    // OR of two empty-checks + NOT(OR equals) — empty rows still match "is not".
    const inner = (prismaWhere.AND as Array<{ OR: unknown[] }>)[0]!;
    expect(inner.OR).toHaveLength(3);
    expect(inner.OR[2]).toEqual({
      NOT: { OR: [{ values: { path: ["st"], equals: "done" } }, { values: { path: ["st"], equals: "cancelled" } }] },
    });
  });

  it("user is_none_of negates on the nested userId path", () => {
    const { prismaWhere } = compileFilterForCustom(
      { op: "and", children: [{ fieldId: "asg", op: "is_none_of", value: ["u1"] }] },
      [field("asg", "user")],
    );
    const inner = (prismaWhere.AND as Array<{ OR: unknown[] }>)[0]!;
    expect(inner.OR[2]).toEqual({ NOT: { OR: [{ values: { path: ["asg", "userId"], equals: "u1" } }] } });
  });
});

describe("compileFilterForCustom — legacy broken filter values", () => {
  it("a condition without its value matches nothing instead of throwing", () => {
    const select: BaseField = {
      ...field("st", "select"),
      config: {
        type: "select",
        options: [{ id: "o1", label: "Open", color: "#7C6FF7" }],
      },
    };
    const { prismaWhere } = compileFilterForCustom(
      { op: "and", children: [{ fieldId: "st", op: "is", value: null }] },
      [select],
    );
    expect(prismaWhere).toEqual({ AND: [{ id: "__no_match__" }] });
  });

  it("label saved from the broken UI compiles to the option id", () => {
    const select: BaseField = {
      ...field("st", "select"),
      config: {
        type: "select",
        options: [{ id: "o1", label: "Open", color: "#7C6FF7" }],
      },
    };
    const { prismaWhere } = compileFilterForCustom(
      { op: "and", children: [{ fieldId: "st", op: "is", value: "Open" }] },
      [select],
    );
    expect(prismaWhere).toEqual({ AND: [{ values: { path: ["st"], equals: "o1" } }] });
  });
});

describe("compileFilterForCustom — date range filter", () => {
  it("in_range with both bounds is inclusive (gte/lte)", () => {
    const { prismaWhere } = compileFilterForCustom(
      { op: "and", children: [{ fieldId: "due", op: "in_range", value: { from: "2026-01-01", to: "2026-02-01" } }] },
      [field("due", "date")],
    );
    expect(prismaWhere).toEqual({
      AND: [
        {
          AND: [
            { values: { path: ["due"], gte: "2026-01-01" } },
            { values: { path: ["due"], lte: "2026-02-01" } },
          ],
        },
      ],
    });
  });

  it("in_range with only a lower bound emits a single gte condition", () => {
    const { prismaWhere } = compileFilterForCustom(
      { op: "and", children: [{ fieldId: "due", op: "in_range", value: { from: "2026-01-01" } }] },
      [field("due", "date")],
    );
    expect(prismaWhere).toEqual({ AND: [{ AND: [{ values: { path: ["due"], gte: "2026-01-01" } }] }] });
  });

  it("in_range with only an upper bound emits a single lte condition", () => {
    const { prismaWhere } = compileFilterForCustom(
      { op: "and", children: [{ fieldId: "due", op: "in_range", value: { to: "2026-02-01" } }] },
      [field("due", "date")],
    );
    expect(prismaWhere).toEqual({ AND: [{ AND: [{ values: { path: ["due"], lte: "2026-02-01" } }] }] });
  });
});

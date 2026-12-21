import { Prisma } from "@prisma/client";
import { NO_VALUE_OPS, normalizeFilterTree, type BaseField, type FilterLeaf, type FilterTree } from "@axon/shared-types";

/** Compiles a FilterTree (flat AND) into the condition for the records of a custom table. */
export function compileFilterForCustom(tree: FilterTree, fields: BaseField[]): { prismaWhere: Prisma.BaseRecordWhereInput } {
  const fieldMap = new Map(fields.map((f) => [f.id, f]));
  const and = normalizeFilterTree(tree, fields).children.map((leaf): Prisma.BaseRecordWhereInput => {
    const field = fieldMap.get(leaf.fieldId);
    return field && !field.deletedAt ? compileLeaf(leaf, field) : { id: "__no_match__" };
  });
  return { prismaWhere: and.length > 0 ? { AND: and } : {} };
}

function compileLeaf(leaf: FilterLeaf, field: BaseField): Prisma.BaseRecordWhereInput {
  const { op, value } = leaf;
  // A condition without its value must not show more than one with a value would.
  if (value == null && !NO_VALUE_OPS.has(op)) return { id: "__no_match__" };
  const path = [field.id];

  // Text / long_text
  if (field.type === "text" || field.type === "long_text") {
    if (op === "equals")
      return { values: { path, equals: value as string } };
    if (op === "contains")
      return { values: { path, string_contains: value as string } };
    if (op === "starts_with")
      return { values: { path, string_starts_with: value as string } };
    if (op === "is_empty") return jsonIsEmpty(field.id);
  }

  // Number
  if (field.type === "number") {
    if (op === "eq") return { values: { path, equals: value as number } };
    if (op === "neq")
      return { NOT: { values: { path, equals: value as number } } };
    if (op === "lt") return { values: { path, lt: value as number } };
    if (op === "lte") return { values: { path, lte: value as number } };
    if (op === "gt") return { values: { path, gt: value as number } };
    if (op === "gte") return { values: { path, gte: value as number } };
    if (op === "is_empty") return jsonIsEmpty(field.id);
  }

  // Date / datetime — stored as ISO strings, compared lexicographically
  if (field.type === "date" || field.type === "datetime") {
    // A day is held as "2026-05-06" or "2026-05-06T00:00:00.000Z".
    if (op === "on") return { values: { path, string_starts_with: (value as string).slice(0, 10) } };
    if (op === "before") return { values: { path, lt: value as string } };
    if (op === "after") return { values: { path, gt: field.type === "date" ? `${(value as string).slice(0, 10)}T99` : (value as string) } };
    if (op === "in_range" && value && typeof value === "object") {
      // Inclusive range; either bound may be omitted (open-ended).
      const { from, to } = value as { from?: string; to?: string };
      const conds: Prisma.BaseRecordWhereInput[] = [];
      if (from) conds.push({ values: { path, gte: from } });
      if (to) conds.push({ values: { path, lte: to } });
      if (conds.length > 0) return { AND: conds };
    }
    if (op === "is_empty") return jsonIsEmpty(field.id);
  }

  // User (assignee) — value stored as { userId }, so filter the nested path.
  if (field.type === "user") {
    const userPath = [field.id, "userId"];
    if (op === "is")
      return { values: { path: userPath, equals: value as string } };
    if (op === "is_not")
      return { NOT: { values: { path: userPath, equals: value as string } } };
    if (op === "is_any_of" && Array.isArray(value)) {
      return { OR: (value as string[]).map((v) => ({ values: { path: userPath, equals: v } })) };
    }
    if (op === "is_none_of" && Array.isArray(value)) {
      return scalarNoneOf(userPath, field.id, value as string[]);
    }
    if (op === "is_empty") return jsonIsEmpty(field.id);
  }

  // Select (single option id)
  if (field.type === "select") {
    if (op === "is") return { values: { path, equals: value as string } };
    if (op === "is_not")
      return { NOT: { values: { path, equals: value as string } } };
    if (op === "is_any_of" && Array.isArray(value)) {
      return { OR: (value as string[]).map((v) => ({ values: { path, equals: v } })) };
    }
    if (op === "is_none_of" && Array.isArray(value)) {
      return scalarNoneOf(path, field.id, value as string[]);
    }
    if (op === "is_empty") return jsonIsEmpty(field.id);
  }

  // Multi-select / relation — array values
  if (field.type === "multi_select" || field.type === "relation") {
    const has = (v: string): Prisma.BaseRecordWhereInput => ({
      // A relation to one record stores the id itself, not a list.
      OR: [{ values: { path, array_contains: [v] } }, { values: { path, equals: v } }],
    });
    if ((op === "contains_any" || op === "is_any_of") && Array.isArray(value)) return { OR: value.map(has) };
    if (op === "contains_all" && Array.isArray(value)) return { AND: value.map(has) };
    // A record with no value has none of them.
    if (op === "is_none_of" && Array.isArray(value)) {
      return { OR: [jsonIsEmpty(field.id), { NOT: { OR: value.map(has) } }] };
    }
    if (op === "is_empty") return jsonIsEmpty(field.id);
  }

  // Checkbox
  if (field.type === "checkbox") {
    if (op === "is_true")
      return { values: { path, equals: true } };
    if (op === "is_false")
      return { values: { path, equals: false } };
  }

  return { id: "__unsupported_op__" };
}

/**
 * "is none of" for a scalar JSON path (select / assignee).
 *
 * A record whose value is unset counts as matching — "Status is not Done"
 * naturally includes entries with no status. So: value is empty OR value is not
 * any of the selected. (`NOT (OR equals)` alone drops nulls under SQL's
 * three-valued logic, so the empty checks are OR-ed in explicitly.)
 */
function scalarNoneOf(
  path: (string | number)[],
  fieldId: string,
  values: string[],
): Prisma.BaseRecordWhereInput {
  return {
    OR: [
      { values: { path: [fieldId], equals: Prisma.DbNull } },
      { values: { path: [fieldId], equals: Prisma.AnyNull } },
      { NOT: { OR: values.map((v) => ({ values: { path, equals: v } })) } },
    ],
  };
}

function jsonIsEmpty(fieldId: string): Prisma.BaseRecordWhereInput {
  return {
    OR: [
      { values: { path: [fieldId], equals: Prisma.DbNull } },
      { values: { path: [fieldId], equals: Prisma.AnyNull } },
    ],
  };
}

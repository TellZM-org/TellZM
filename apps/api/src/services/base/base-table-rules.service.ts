import type { PrismaClient, Prisma } from "@prisma/client";
import type { ServiceError } from "../../lib/service-result.js";

/**
 * AnyState workspace resolver for :ruleId (lib/workspace-guard.ts exports no
 * rule variant): same lookup shape as the guard's resolveBaseTableRule, but
 * the rule's own deletedAt is IGNORED. DELETE /base-table-rules/:ruleId is
 * idempotent — a member re-deleting an already-soft-deleted rule must keep
 * getting 2xx, which the plain resolver (null on soft-deleted rows) would
 * turn into a 404. Missing rows return null. Signature matches the guard's
 * WorkspaceResolver; the membership floor still refuses every stranger.
 */
export async function resolveBaseTableRuleAnyState(
  prisma: PrismaClient,
  id: string,
): Promise<{ workspaceId: string; parentId?: string } | null> {
  const row = await prisma.baseTableRule.findUnique({
    where: { id },
    select: { workspaceId: true, tableId: true },
  });
  return row ? { workspaceId: row.workspaceId, parentId: row.tableId } : null;
}

export type RuleTrigger = "created" | "updated" | "deleted";

export type RuleCondition = {
  fieldId: string;
  op: "equals" | "not_equals" | "is_empty" | "is_not_empty" | "contains" | "gt" | "lt";
  value?: unknown;
};

export type RuleAction =
  | { type: "set"; fieldId: string; value: unknown }
  | { type: "soft_delete" };

export type Rule = {
  id: string;
  tableId: string;
  workspaceId: string;
  name: string;
  trigger: RuleTrigger;
  conditions: RuleCondition[];
  actions: RuleAction[];
  isActive: boolean;
};

// ─── CRUD ────────────────────────────────────────────────────

export async function listRules(prisma: PrismaClient, tableId: string) {
  const rows = await prisma.baseTableRule.findMany({
    where: { tableId, deletedAt: null },
    orderBy: { createdAt: "asc" },
  });
  return rows.map(toRule);
}

export async function createRule(
  prisma: PrismaClient,
  data: {
    tableId: string;
    workspaceId: string;
    name: string;
    trigger: RuleTrigger;
    conditions: RuleCondition[];
    actions: RuleAction[];
    createdById: string;
  },
) {
  const row = await prisma.baseTableRule.create({
    data: {
      tableId: data.tableId,
      workspaceId: data.workspaceId,
      name: data.name,
      trigger: data.trigger,
      conditions: data.conditions as unknown as Prisma.InputJsonValue,
      actions: data.actions as unknown as Prisma.InputJsonValue,
      createdById: data.createdById,
    },
  });
  return toRule(row);
}

export async function updateRule(
  prisma: PrismaClient,
  ruleId: string,
  patch: Partial<Pick<Rule, "name" | "trigger" | "conditions" | "actions" | "isActive">>,
) {
  const data: Record<string, unknown> = {};
  if (patch.name !== undefined) data["name"] = patch.name;
  if (patch.trigger !== undefined) data["trigger"] = patch.trigger;
  if (patch.conditions !== undefined) data["conditions"] = patch.conditions;
  if (patch.actions !== undefined) data["actions"] = patch.actions;
  if (patch.isActive !== undefined) data["isActive"] = patch.isActive;
  const row = await prisma.baseTableRule.update({
    where: { id: ruleId },
    data: data as Prisma.BaseTableRuleUpdateInput,
  });
  return toRule(row);
}

export async function deleteRule(prisma: PrismaClient, ruleId: string) {
  await prisma.baseTableRule.update({
    where: { id: ruleId },
    data: { deletedAt: new Date() },
  });
}

// ─── Rule-target validation (spec 078, access-control.md §2 item 5) ──────────

/**
 * Structural shape of the rule parts that can reference a field, so both the
 * Zod-parsed route bodies and the stored RuleAction/RuleCondition types
 * satisfy it without casts.
 */
type RuleFieldRefs = {
  conditions?: ReadonlyArray<{ fieldId?: unknown }>;
  actions?: ReadonlyArray<{ type?: unknown; fieldId?: unknown }>;
};

/**
 * A rule's conditions and `set` actions name fields in the request BODY, which
 * the URL workspace guard never sees. Every referenced field must be a live
 * field of the rule's own table — anything else (another workspace's field, or
 * a field of a different table the rule would never apply to) is a 404, the
 * same answer as a missing row. One query.
 */
export async function assertRuleFieldsInTable(
  prisma: PrismaClient,
  tableId: string,
  parts: RuleFieldRefs,
): Promise<ServiceError | null> {
  const ids = new Set<string>();
  for (const c of parts.conditions ?? []) {
    if (c && typeof c.fieldId === "string") ids.add(c.fieldId);
  }
  for (const a of parts.actions ?? []) {
    if (a && a.type === "set" && typeof a.fieldId === "string") ids.add(a.fieldId);
  }
  if (ids.size === 0) return null;
  const rows = await prisma.baseField.findMany({
    where: { id: { in: [...ids] }, tableId, deletedAt: null },
    select: { id: true },
  });
  if (rows.length === ids.size) return null;
  return { error: "NOT_FOUND", message: "Rule references a field that does not exist on this table" };
}

/**
 * Patch-route variant: resolves the rule's own table first (PATCH and DELETE
 * carry only :ruleId), then applies the same field-ownership check to the
 * conditions/actions in the patch. A missing rule is the guard's problem —
 * this stays 404-safe if ever called without it.
 */
export async function assertRulePatchFields(
  prisma: PrismaClient,
  ruleId: string,
  patch: RuleFieldRefs,
): Promise<ServiceError | null> {
  if (patch.conditions === undefined && patch.actions === undefined) return null;
  const rule = await prisma.baseTableRule.findUnique({
    where: { id: ruleId },
    select: { tableId: true },
  });
  if (!rule) return { error: "NOT_FOUND", message: "Rule not found" };
  return assertRuleFieldsInTable(prisma, rule.tableId, patch);
}

// ─── Engine ──────────────────────────────────────────────────

/**
 * Run all active rules for the given table that match the given trigger.
 * Returns the (possibly mutated) record values for downstream callers — the rule
 * engine can synchronously mutate field values via `set` actions, which the caller
 * may then merge back into the record before saving.
 *
 * If a rule fires `soft_delete`, the record is marked deleted in the same call.
 */
export async function runRules(
  prisma: PrismaClient,
  args: {
    tableId: string;
    trigger: RuleTrigger;
    recordId: string;
    values: Record<string, unknown>;
  },
): Promise<{ values: Record<string, unknown>; deleted: boolean }> {
  const rules = await prisma.baseTableRule.findMany({
    where: { tableId: args.tableId, trigger: args.trigger, isActive: true, deletedAt: null },
  });
  if (rules.length === 0) return { values: args.values, deleted: false };

  let values = { ...args.values };
  let deleted = false;

  for (const ruleRow of rules) {
    const rule = toRule(ruleRow);
    if (!conditionsMatch(values, rule.conditions)) continue;
    for (const action of rule.actions) {
      if (action.type === "set") {
        values = { ...values, [action.fieldId]: action.value };
      } else if (action.type === "soft_delete") {
        deleted = true;
      }
    }
  }

  return { values, deleted };
}

function conditionsMatch(
  values: Record<string, unknown>,
  conditions: RuleCondition[],
): boolean {
  for (const c of conditions) {
    const v = values[c.fieldId];
    switch (c.op) {
      case "equals":
        if (v !== c.value) return false;
        break;
      case "not_equals":
        if (v === c.value) return false;
        break;
      case "is_empty":
        if (v !== null && v !== undefined && v !== "") return false;
        break;
      case "is_not_empty":
        if (v === null || v === undefined || v === "") return false;
        break;
      case "contains":
        if (typeof v !== "string" || typeof c.value !== "string" || !v.includes(c.value)) return false;
        break;
      case "gt":
        if (typeof v !== "number" || typeof c.value !== "number" || v <= c.value) return false;
        break;
      case "lt":
        if (typeof v !== "number" || typeof c.value !== "number" || v >= c.value) return false;
        break;
    }
  }
  return true;
}

function toRule(row: {
  id: string;
  tableId: string;
  workspaceId: string;
  name: string;
  trigger: string;
  conditions: unknown;
  actions: unknown;
  isActive: boolean;
}): Rule {
  return {
    id: row.id,
    tableId: row.tableId,
    workspaceId: row.workspaceId,
    name: row.name,
    trigger: row.trigger as RuleTrigger,
    conditions: (row.conditions as RuleCondition[]) ?? [],
    actions: (row.actions as RuleAction[]) ?? [],
    isActive: row.isActive,
  };
}

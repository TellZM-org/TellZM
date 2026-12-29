/**
 * Reads a process step needs, for whoever holds the step (spec 078 T251, kept by spec 081).
 *
 * Owner decision 2026-12-13: whoever holds a step in a process, now or one already done, may open that
 * process. The step's screen also loads the step's form and resolves its option lists, which ask for
 * `view_forms`; a guest has none since 2026-12-20 (owner decision). These two checks let the step holder read
 * exactly the forms of the steps they hold and the option lists those forms use: no other form, no list.
 */
import type { PrismaClient } from "@prisma/client";
import type { FormProcessNodeDef, NodeState } from "@axon/shared-types";
import { hasCapability } from "../permission-resolver.service.js";

/** The ids of the forms of every step this person holds in the workspace's processes. */
async function formsOfHeldSteps(prisma: PrismaClient, userId: string, workspaceId: string): Promise<Set<string>> {
  const instances = await prisma.formProcessInstance.findMany({
    where: { workspaceId, nodeStates: { array_contains: [{ assigneeId: userId }] } },
    select: { nodeStates: true, nodesSnapshot: true, template: { select: { nodes: true } } },
  });
  const forms = new Set<string>();
  for (const inst of instances) {
    const states = (Array.isArray(inst.nodeStates) ? inst.nodeStates : []) as unknown as NodeState[];
    const held = new Set(states.filter((s) => s.assigneeId === userId).map((s) => s.ref));
    const nodes = (Array.isArray(inst.nodesSnapshot) ? inst.nodesSnapshot : inst.template?.nodes ?? []) as unknown as FormProcessNodeDef[];
    for (const node of Array.isArray(nodes) ? nodes : []) {
      if (held.has(node.ref) && node.formId) forms.add(node.formId);
    }
  }
  return forms;
}

/** All forms with `view_forms`; without it the forms of the steps the person holds. */
export async function readableForms(prisma: PrismaClient, userId: string, workspaceId: string): Promise<"all" | Set<string>> {
  return (await hasCapability(prisma, userId, workspaceId, "view_forms")) ? "all" : formsOfHeldSteps(prisma, userId, workspaceId);
}

/** `view_forms`, or holding a step whose form this is. */
export async function mayReadForm(prisma: PrismaClient, userId: string, workspaceId: string, formId: string): Promise<boolean> {
  const forms = await readableForms(prisma, userId, workspaceId);
  return forms === "all" || forms.has(formId);
}

function namesSource(value: unknown, sourceId: string): boolean {
  if (Array.isArray(value)) return value.some((v) => namesSource(v, sourceId));
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    if (record.optionSourceId === sourceId) return true;
    return Object.values(record).some((v) => namesSource(v, sourceId));
  }
  return false;
}

/** `view_forms`, or holding a step whose form takes its choices from this option list. */
export async function mayResolveOptionSource(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
  sourceId: string,
): Promise<boolean> {
  if (await hasCapability(prisma, userId, workspaceId, "view_forms")) return true;
  const formIds = [...(await formsOfHeldSteps(prisma, userId, workspaceId))];
  if (formIds.length === 0) return false;
  const forms = await prisma.form.findMany({ where: { id: { in: formIds }, workspaceId }, select: { fields: true } });
  return forms.some((f) => namesSource(f.fields, sourceId));
}

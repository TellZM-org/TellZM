import type { Prisma, PrismaClient } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import { z } from "zod";
import { administratorWhere, isAdministrator } from "../administrators.js";
import { dispatchNotification } from "../notification-dispatcher.service.js";
import { actionStepsOf } from "./authority.service.js";
import { publishWorkflowUpdated } from "./socket-emit.js";

// The address of an endpoint is no part of a workflow's rules, but it decides who gets what the workflow sends. So a new
// address counts as a change of every workflow that sends there (spec 088, FR-029). When somebody else than the owner of
// the workflow or an administrator sets it, the workflow sends nothing there until one of them confirms it, or sets an
// address. `Workflow.heldEndpointIds` is the only place that says so: no save, version or approval of the workflow
// touches it. The rest of the workflow goes on.

/** The reason in the history of a run whose step was left out. */
export const ADDRESS_WAITS = "The address was changed and waits for the workflow's owner or an admin";

/** Read it after the address: both are written in one transaction, so a new address is never seen without its hold. */
export async function addressWaits(prisma: PrismaClient, workflowId: string, endpointId: string): Promise<boolean> {
  return (await prisma.workflow.count({ where: { id: workflowId, heldEndpointIds: { has: endpointId } } })) > 0;
}

/** The workflows of the workspace whose rules, or a version that may run or waits, name the endpoint. */
function workflowsNaming(db: Prisma.TransactionClient, workspaceId: string, endpointId: string) {
  return db.$queryRaw<{ id: string; name: string; ownerId: string; held: boolean }[]>`
    SELECT w."id", w."name", w."ownerId", ${endpointId} = ANY(w."heldEndpointIds") AS "held" FROM "Workflow" w
    WHERE w."workspaceId" = ${workspaceId} AND (
      ${endpointId} = ANY(w."heldEndpointIds")
      OR EXISTS (SELECT 1 FROM "WorkflowRule" r WHERE r."workflowId" = w."id" AND strpos(r."steps"::text, ${endpointId}) > 0)
      OR EXISTS (SELECT 1 FROM "WorkflowApproval" a WHERE a."workflowId" = w."id" AND a."status" IN ('APPROVED', 'PENDING')
        AND strpos(a."definition"::text, ${endpointId}) > 0))`;
}

/** Writes a new address with `write` and holds it back, or releases it, for each workflow that sends there. */
export async function changeAddress<T>(
  prisma: PrismaClient,
  input: { workspaceId: string; endpointId: string; changerId: string },
  write: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<{ written: T; waitingWorkflows: number }> {
  const { workspaceId, endpointId, changerId } = input;
  const decidesAll = await isAdministrator(prisma, { workspaceId, userId: changerId });

  const { written, waiting, released } = await prisma.$transaction(async (tx) => {
    // First, because it locks the endpoint: of two changes at once, the later one decides about the later address.
    const written = await write(tx);
    const workflows = await workflowsNaming(tx, workspaceId, endpointId);
    const decides = ({ ownerId }: { ownerId: string }) => decidesAll || ownerId === changerId;
    const waiting = workflows.filter((workflow) => !decides(workflow));
    const released = workflows.filter((workflow) => decides(workflow) && workflow.held);
    await hold(tx, waiting.filter(({ held }) => !held).map(({ id }) => id), endpointId);
    await release(tx, released.map(({ id }) => id), endpointId);
    return { written, waiting, released };
  });

  for (const { id } of [...waiting, ...released]) publishWorkflowUpdated(workspaceId, id);
  // Once per wait: an address changed back and forth sends no second notice.
  const news = waiting.filter(({ held }) => !held);
  if (news.length > 0) await tellDeciders(prisma, workspaceId, news);
  return { written, waitingWorkflows: waiting.length };
}

async function hold(tx: Prisma.TransactionClient, ids: string[], endpointId: string): Promise<void> {
  await tx.workflow.updateMany({ where: { id: { in: ids }, NOT: { heldEndpointIds: { has: endpointId } } }, data: { heldEndpointIds: { push: endpointId } } });
}

async function release(tx: Prisma.TransactionClient, ids: string[], endpointId: string): Promise<void> {
  if (ids.length === 0) return;
  await tx.$executeRaw`UPDATE "Workflow" SET "heldEndpointIds" = array_remove("heldEndpointIds", ${endpointId}) WHERE "id" = ANY(${ids})`;
}

async function tellDeciders(prisma: PrismaClient, workspaceId: string, workflows: readonly { id: string; name: string; ownerId: string }[]): Promise<void> {
  const [admins, workspace] = await Promise.all([
    prisma.workspaceMember.findMany({ where: { ...administratorWhere(workspaceId), user: { deletedAt: null, isDemoUser: false } }, select: { userId: true } }),
    prisma.workspace.findUnique({ where: { id: workspaceId }, select: { slug: true } }),
  ]);
  for (const { id, name, ownerId } of workflows) {
    for (const userId of new Set([ownerId, ...admins.map((admin) => admin.userId)])) {
      await dispatchNotification(prisma, {
        typeKey: "workflow.approval_requested",
        userId,
        workspaceId,
        about: { workspaceId },
        title: "A new address waits for you",
        body: `Somebody changed an address to which ${name} sends data. It sends nothing there until you confirm the address.`,
        data: { workflowId: id, url: `/${workspace?.slug ?? workspaceId}/workflows/${id}` },
      });
    }
  }
}

/** An address that waits, as the workflow's page shows it. `url` only for somebody who may confirm it. */
export type WaitingAddress = { endpointId: string; name: string; url: string | null };

type HeldRow = { ownerId: string; workspaceId: string; heldEndpointIds: string[]; rules: { steps: unknown }[] };

export async function waitingAddresses(prisma: PrismaClient, workflow: HeldRow, userId: string): Promise<WaitingAddress[]> {
  if (workflow.heldEndpointIds.length === 0) return [];
  // One that the rules no longer name stays held, and is not shown.
  const named = new Set(workflow.rules.flatMap(({ steps }) => {
    const parsed = z.array(workflowV2.StepSchema).safeParse(steps);
    return parsed.success ? actionStepsOf(parsed.data).map((step) => step.config["endpointId"]) : [];
  }));
  const ids = workflow.heldEndpointIds.filter((id) => named.has(id));
  if (ids.length === 0) return [];
  const mayConfirm = await decidesAddress(prisma, workflow, userId);
  const endpoints = await prisma.webhookEndpoint.findMany({
    where: { id: { in: ids }, workspaceId: workflow.workspaceId },
    select: { id: true, name: true, url: true },
    orderBy: { name: "asc" },
  });
  return endpoints.map(({ id, name, url }) => ({ endpointId: id, name, url: mayConfirm ? url : null }));
}

async function decidesAddress(prisma: PrismaClient, workflow: { ownerId: string; workspaceId: string }, userId: string): Promise<boolean> {
  return workflow.ownerId === userId || (await isAdministrator(prisma, { workspaceId: workflow.workspaceId, userId }));
}

/** The owner or an administrator confirms the address they were shown. Another one since then is not confirmed. */
export async function confirmAddress(
  prisma: PrismaClient,
  input: { workflowId: string; endpointId: string; url: string; userId: string; senderSocketId?: string },
): Promise<{ ok: true } | { error: "NOT_FOUND" | "FORBIDDEN" | "CONFLICT"; message: string }> {
  const { workflowId, endpointId, url, userId } = input;
  const workflow = await prisma.workflow.findUnique({ where: { id: workflowId }, select: { ownerId: true, workspaceId: true, heldEndpointIds: true } });
  if (workflow === null || !workflow.heldEndpointIds.includes(endpointId)) return { error: "NOT_FOUND", message: "No address waits here" };
  if (!(await decidesAddress(prisma, workflow, userId))) {
    return { error: "FORBIDDEN", message: "Only the workflow's owner or an admin can confirm the address" };
  }
  const isSame = await prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<{ url: string }[]>`
      SELECT "url" FROM "WebhookEndpoint" WHERE "id" = ${endpointId} AND "workspaceId" = ${workflow.workspaceId} FOR UPDATE`;
    if (rows[0]?.url !== url) return false;
    await release(tx, [workflowId], endpointId);
    return true;
  });
  if (!isSame) return { error: "CONFLICT", message: "The address was changed again. Look at the new one first." };
  publishWorkflowUpdated(workflow.workspaceId, workflowId, input.senderSocketId);
  return { ok: true };
}

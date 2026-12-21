import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { publishWorkflowEvents, type WorkflowEvent } from "../workflow/events.js";

// Node transitions of a process instance (spec 080, T116; contracts/catalogue.md):
// `form_process.node_entered` when a node becomes active, `form_process.node_completed` when it becomes
// completed. The engine changes `nodeStates` in place from several paths. Each path takes a snapshot of the
// statuses when it loads the instance, and after its own write has committed it publishes the transitions
// between the snapshot and the states it wrote. A status that did not change publishes nothing.

/** A node's status by ref, as it was when a path loaded the instance. */
export type NodeStatusSnapshot = ReadonlyMap<string, string>;

/** The statuses of the given node states, keyed by ref. */
export function snapshotNodeStatuses(states: readonly { ref: string; status: string }[]): NodeStatusSnapshot {
  return new Map(states.map((state) => [state.ref, state.status]));
}

/** What the events name: the instance, its process template, and the person whose action made the change. */
export type NodeEventContext = {
  workspaceId: string;
  templateId: string;
  instanceId: string;
  actorId: string | null;
};

/** The node events of the transitions from `before` to `after`. Pure apart from the event ids. */
export function nodeTransitionEvents(
  ctx: NodeEventContext,
  before: NodeStatusSnapshot,
  after: readonly { ref: string; status: string }[],
): WorkflowEvent[] {
  const events: WorkflowEvent[] = [];
  for (const state of after) {
    if (before.get(state.ref) === state.status) continue;

    let type: "form_process.node_entered" | "form_process.node_completed";
    if (state.status === "active") type = "form_process.node_entered";
    else if (state.status === "completed") type = "form_process.node_completed";
    else continue;

    events.push({
      eventId: randomUUID(),
      type,
      workspaceId: ctx.workspaceId,
      actorId: ctx.actorId,
      item: { kind: "process", id: ctx.instanceId },
      data: { templateId: ctx.templateId, nodeId: state.ref },
    });
  }
  return events;
}

/** Publishes the node transitions of one committed engine write. Never throws (the publisher does not). */
export async function publishNodeTransitions(
  prisma: PrismaClient,
  ctx: NodeEventContext,
  before: NodeStatusSnapshot,
  after: readonly { ref: string; status: string }[],
): Promise<void> {
  const events = nodeTransitionEvents(ctx, before, after);
  if (events.length > 0) await publishWorkflowEvents(prisma, events);
}

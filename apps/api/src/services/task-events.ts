import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { workflowV2 } from "@axon/shared-types";
import { getRealtimeSocketService } from "../lib/realtime-slot.js";
import { reportError } from "../lib/instrument.js";
import { emitEvent } from "./outbound-events/event-bus.js";
import { publishWorkflowEvents, type EventOrigin, type PublishResult } from "./workflow/events.js";
import { cancelWaitingRuns } from "./workflow/waiting-runs.js";
import { ITEM_DELETED } from "./workflow/run-reasons.js";

// Task change publisher (spec 080, T022, R5). Every task change makes three
// publications, all from here, so the routes and services do not repeat them:
//   1. the live socket event to `workspace:<id>` (sender excluded when known)
//   2. the outbound event (`emitEvent`), under the names that already exist
//   3. the workflow events (contracts/events.md), with before, after and changed
// Each one is guarded: a failing sink is reported and the other two still run.

type WorkflowEvent = workflowV2.WorkflowEvent;

/** The task fields that the publications read. A full Prisma `Task` satisfies it. */
export type TaskSnapshot = {
  id: string;
  workspaceId: string;
  projectId: string;
  sectionId: string | null;
  parentTaskId: string | null;
  title: string;
  status: string;
  priority: string;
  assigneeId: string | null;
  creatorId: string;
  dueDate: Date | string | null;
};

/**
 * One task change. `task` is the task as it is now; the route passes the full
 * object it returns, so the outbound payloads keep their current shape.
 * `changed` lists the field keys that differ (`status`, `priority`, `assigneeId`,
 * `dueDate`, `sectionId`, `projectId`, ...). `changes` is the request body of an
 * update, sent on the socket as before.
 */
export type TaskChange<T extends TaskSnapshot = TaskSnapshot> =
  | { kind: "created"; task: T; actorId: string | null }
  | {
      kind: "updated";
      task: T;
      before: TaskSnapshot;
      changed: string[];
      changes: Record<string, unknown>;
      actorId: string | null;
    }
  | {
      kind: "moved";
      task: T;
      before: TaskSnapshot;
      changed: string[];
      sortOrder: number;
      actorId: string | null;
    }
  | { kind: "deleted"; task: T; actorId: string | null };

export type PublishTaskChangeOptions = {
  /** The request's socket, excluded from the live event. Absent for assistant tools and workflows. */
  senderSocketId?: string;
  /** Set when a workflow run made the change, so its events can chain (contracts/events.md rule 3). */
  origin?: EventOrigin;
  /**
   * When true, the outbound and workflow sinks run in the background and the call returns right
   * after the socket emit. A person's change takes this path (the service sets it when no workflow
   * source is given), so a slow sink never holds the request. A workflow action leaves it false:
   * the runner needs `chainStopped` from the publish. Default false.
   */
  deferSinks?: boolean;
};

/** What a publish returns. `deferred` is set when the sinks run in the background (no result yet). */
export type TaskPublishResult = PublishResult & { deferred?: true };

/**
 * Matches the completed statuses, the same test as the outbound `task.completed`
 * event. The workflow trigger `task.completed` uses the same set (triggers/task.ts).
 */
const DONE_STATUS = /^(done|completed)$/i;

/** Whether a status is a completed one. */
function isDone(status: string): boolean {
  return DONE_STATUS.test(status);
}

function isoOrNull(value: Date | string | null): string | null {
  if (value === null) return null;
  if (typeof value === "string") return value;
  return Number.isNaN(value.getTime()) ? null : value.toISOString();
}

/**
 * The task as a workflow event sees it: the field names of the catalogue's task
 * fields, plus `isSubtask` (read by task.created's filter). Dates are ISO strings.
 */
export function taskState(task: TaskSnapshot): Record<string, unknown> {
  return {
    id: task.id,
    workspaceId: task.workspaceId,
    projectId: task.projectId,
    sectionId: task.sectionId,
    parentTaskId: task.parentTaskId,
    isSubtask: task.parentTaskId !== null,
    title: task.title,
    status: task.status,
    priority: task.priority,
    assigneeId: task.assigneeId,
    creatorId: task.creatorId,
    dueDate: isoOrNull(task.dueDate),
  };
}

/**
 * The workflow events one task change produces (contracts/catalogue.md, "Fires
 * from"). Pure apart from the event ids, which come from `newId` (a uuid by default).
 * Each trigger still applies its own filter in the publisher, so this only decides
 * which triggers can see the change at all.
 */
export function deriveTaskWorkflowEvents(
  change: TaskChange,
  newId: () => string = randomUUID,
): WorkflowEvent[] {
  const task = change.task;
  const events: WorkflowEvent[] = [];

  const push = (
    type: WorkflowEvent["type"],
    state: { before?: Record<string, unknown>; after?: Record<string, unknown>; changed?: string[] },
  ): void => {
    events.push({
      eventId: newId(),
      type,
      workspaceId: task.workspaceId,
      projectId: task.projectId,
      actorId: change.actorId,
      item: { kind: "task", id: task.id },
      data: {},
      ...state,
    });
  };

  switch (change.kind) {
    case "created": {
      push("task.created", { after: taskState(task) });
      // A task created with an assignee is an assignment too (orchestrator ruling).
      if (task.assigneeId !== null) push("task.assigned", { after: taskState(task) });
      if (task.parentTaskId !== null) push("subtask.added", { after: taskState(task) });
      if (task.sectionId !== null) push("task.entered_section", { after: taskState(task) });
      return events;
    }

    case "updated": {
      const { changed } = change;
      const before = taskState(change.before);
      const withChange = (): { before: Record<string, unknown>; after: Record<string, unknown>; changed: string[] } => ({
        before,
        after: taskState(task),
        changed,
      });

      if (changed.includes("status")) {
        push("task.status_changed", withChange());
        // Completed means done or completed, and the change must have moved the task into it.
        if (isDone(task.status) && !isDone(change.before.status)) push("task.completed", withChange());
      }
      if (changed.includes("assigneeId") && task.assigneeId !== null) push("task.assigned", withChange());
      if (changed.includes("priority")) push("task.priority_changed", withChange());
      if (changed.includes("dueDate")) push("task.due_date_changed", withChange());
      if (changed.includes("sectionId") && task.sectionId !== null) push("task.entered_section", withChange());
      return events;
    }

    case "moved": {
      const projectChanged = change.before.projectId !== task.projectId;
      const sectionChanged = change.before.sectionId !== task.sectionId;
      // A reorder inside the same section and project is not a move.
      if (!projectChanged && !sectionChanged) return events;

      const state = {
        before: taskState(change.before),
        after: taskState(task),
        changed: change.changed,
      };
      push("task.moved", state);
      if (task.sectionId !== null) {
        push("task.entered_section", { before: taskState(change.before), after: taskState(task), changed: change.changed });
      }
      return events;
    }

    case "deleted": {
      push("task.deleted", { after: taskState(task) });
      return events;
    }
  }
}

/** The socket event, as the task routes sent it before (plus the real `fromSection`). */
function sendSocket(change: TaskChange, senderSocketId: string | undefined): void {
  const socket = getRealtimeSocketService();
  if (!socket) return;
  const task = change.task;
  switch (change.kind) {
    case "created":
      socket.emitToWorkspace(task.workspaceId, "task:created", { task }, senderSocketId);
      return;
    case "updated":
      socket.emitToWorkspace(
        task.workspaceId,
        "task:updated",
        { taskId: task.id, changes: change.changes },
        senderSocketId,
      );
      return;
    case "moved":
      socket.emitToWorkspace(
        task.workspaceId,
        "task:moved",
        {
          taskId: task.id,
          fromSection: change.before.sectionId,
          toSection: task.sectionId,
          sortOrder: change.sortOrder,
        },
        senderSocketId,
      );
      return;
    case "deleted":
      socket.emitToWorkspace(
        task.workspaceId,
        "task:deleted",
        { taskId: task.id, projectId: task.projectId },
        senderSocketId,
      );
      return;
  }
}

/** The outbound events, under the names that already exist. A move has none today. */
async function sendOutbound(prisma: PrismaClient, change: TaskChange): Promise<void> {
  const task = change.task;
  switch (change.kind) {
    case "created":
      await emitEvent(prisma, task.workspaceId, "task.created", task);
      return;
    case "updated":
      await emitEvent(prisma, task.workspaceId, "task.updated", task);
      if (change.changed.includes("status") && DONE_STATUS.test(task.status)) {
        await emitEvent(prisma, task.workspaceId, "task.completed", task);
      }
      return;
    case "moved":
      return;
    case "deleted":
      await emitEvent(prisma, task.workspaceId, "task.deleted", { id: task.id, projectId: task.projectId });
      // Runs waiting on this task end now with the reason (T121), not at their resume time.
      await cancelWaitingRuns(prisma, { itemKind: "task", itemId: task.id }, ITEM_DELETED);
      return;
  }
}

/**
 * Publishes one task change to the three sinks, in order: socket, outbound,
 * workflow. Each sink is guarded on its own, so a failure is reported and the
 * rest still run. It never throws.
 */
export async function publishTaskChange<T extends TaskSnapshot>(
  prisma: PrismaClient,
  change: TaskChange<T>,
  opts: PublishTaskChangeOptions = {},
): Promise<TaskPublishResult> {
  const context = contextOf(change);

  try {
    sendSocket(change, opts.senderSocketId);
  } catch (err) {
    reportError(err, { tags: { ...context, sink: "socket" } });
  }

  if (opts.deferSinks) {
    // Background: nothing awaits these, so a sink that never returns cannot hold the request.
    // The events are derived now, from the change as it was committed.
    const events = deriveTaskWorkflowEvents(change);
    void outboundSink(prisma, change);
    void workflowSink(prisma, events, opts.origin, context);
    return { enqueued: 0, chainStopped: [], deferred: true };
  }

  await outboundSink(prisma, change);
  // The workflow sink's result goes back to the caller, so a workflow action can record
  // a "chain stopped" on its run. A failed sink returns zeros.
  return workflowSink(prisma, deriveTaskWorkflowEvents(change), opts.origin, context);
}

/** The tags every report from one change carries. */
function contextOf(change: TaskChange): { area: string; kind: string; taskId: string; workspaceId: string } {
  return { area: "task-publish", kind: change.kind, taskId: change.task.id, workspaceId: change.task.workspaceId };
}

/** The outbound sink for one change. Never throws. */
async function outboundSink(prisma: PrismaClient, change: TaskChange): Promise<void> {
  try {
    await sendOutbound(prisma, change);
  } catch (err) {
    reportError(err, { tags: { ...contextOf(change), sink: "outbound" } });
  }
}

/** The outbound sink for each change, in order. Never throws. */
async function outboundSinks(prisma: PrismaClient, changes: TaskChange[]): Promise<void> {
  for (const change of changes) await outboundSink(prisma, change);
}

/** The workflow sink for a set of events. A failed sink returns zeros; never throws. */
async function workflowSink(
  prisma: PrismaClient,
  events: WorkflowEvent[],
  origin: EventOrigin | undefined,
  tags: Record<string, string>,
): Promise<PublishResult> {
  try {
    return await publishWorkflowEvents(prisma, events, origin);
  } catch (err) {
    reportError(err, { tags: { ...tags, sink: "workflow" } });
    return { enqueued: 0, chainStopped: [] };
  }
}

/**
 * Publishes several task changes from one bulk action (spec 080, T034, contracts/events.md
 * rule 2). Sockets and outbound events go out one change at a time, as in
 * `publishTaskChange`; the workflow events of every change go to the publisher in one call.
 * The caller has already committed each change. Never throws.
 */
export async function publishTaskChanges<T extends TaskSnapshot>(
  prisma: PrismaClient,
  changes: TaskChange<T>[],
  opts: PublishTaskChangeOptions = {},
): Promise<TaskPublishResult> {
  for (const change of changes) {
    try {
      sendSocket(change, opts.senderSocketId);
    } catch (err) {
      reportError(err, { tags: { ...contextOf(change), sink: "socket" } });
    }
  }

  const events = changes.flatMap((change) => deriveTaskWorkflowEvents(change));
  const tags = { area: "task-publish", sink: "workflow", batch: String(changes.length) };

  if (opts.deferSinks) {
    void outboundSinks(prisma, changes);
    if (events.length > 0) void workflowSink(prisma, events, opts.origin, tags);
    return { enqueued: 0, chainStopped: [], deferred: true };
  }

  await outboundSinks(prisma, changes);
  if (events.length === 0) return { enqueued: 0, chainStopped: [] };
  return workflowSink(prisma, events, opts.origin, tags);
}

/** Live comment change (ids only — no comment text on the wire). */
export function publishTaskCommentEvent(
  task: { taskId: string; workspaceId: string },
  payload: { commentId: string; action: "added" | "updated" | "deleted" },
  senderSocketId?: string,
): void {
  try {
    getRealtimeSocketService()?.emitToWorkspace(
      task.workspaceId,
      "task:updated",
      {
        taskId: task.taskId,
        changes: { commentEvent: payload },
      },
      senderSocketId,
    );
  } catch (err) {
    reportError(err, { tags: { area: "task-comment", sink: "socket", taskId: task.taskId } });
  }
}

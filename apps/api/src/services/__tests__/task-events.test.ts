/**
 * The task change publisher (spec 080, T022). The derivation is pure and tested
 * directly. The three sinks are mocked, so the test shows the calls, their order
 * and that one failing sink does not stop the others.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Server } from "socket.io";
import type { PrismaClient } from "@prisma/client";
import { SocketService } from "../../lib/socket-service.js";
import { getRealtimeSocketService } from "../../lib/realtime-slot.js";
import { reportError } from "../../lib/instrument.js";
import { emitEvent } from "../outbound-events/event-bus.js";
import { publishWorkflowEvents } from "../workflow/events.js";
import {
  deriveTaskWorkflowEvents,
  publishTaskChange,
  type TaskChange,
  type TaskSnapshot,
} from "../task-events.js";

vi.mock("../../lib/realtime-slot.js", () => ({ getRealtimeSocketService: vi.fn() }));
vi.mock("../../lib/instrument.js", () => ({ reportError: vi.fn() }));
vi.mock("../outbound-events/event-bus.js", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("../workflow/events.js", () => ({
  publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
}));

function snapshot(over: Partial<TaskSnapshot> = {}): TaskSnapshot {
  return {
    id: "t1",
    workspaceId: "ws1",
    projectId: "p1",
    sectionId: "s1",
    parentTaskId: null,
    title: "Write the spec",
    status: "todo",
    priority: "MEDIUM",
    assigneeId: null,
    creatorId: "u1",
    dueDate: null,
    ...over,
  };
}

/** Deterministic event ids, so a test can name each event. */
function ids(): () => string {
  let n = 0;
  return () => `e${++n}`;
}

const types = (change: TaskChange): string[] => deriveTaskWorkflowEvents(change, ids()).map((e) => e.type);

describe("deriveTaskWorkflowEvents", () => {
  describe("created", () => {
    it("a plain task in a section fires task.created and task.entered_section", () => {
      const events = deriveTaskWorkflowEvents({ kind: "created", task: snapshot(), actorId: "u9" }, ids());
      expect(events.map((e) => e.type)).toEqual(["task.created", "task.entered_section"]);
      const created = events[0];
      expect(created?.workspaceId).toBe("ws1");
      expect(created?.projectId).toBe("p1");
      expect(created?.actorId).toBe("u9");
      expect(created?.item).toEqual({ kind: "task", id: "t1" });
      expect(created?.after?.["isSubtask"]).toBe(false);
      expect(created?.before).toBeUndefined();
      expect(created?.changed).toBeUndefined();
    });

    it("a subtask fires subtask.added and reports isSubtask true", () => {
      const events = deriveTaskWorkflowEvents(
        { kind: "created", task: snapshot({ parentTaskId: "parent" }), actorId: null },
        ids(),
      );
      expect(events.map((e) => e.type)).toEqual(["task.created", "subtask.added", "task.entered_section"]);
      expect(events[0]?.after?.["isSubtask"]).toBe(true);
      expect(events[1]?.after?.["parentTaskId"]).toBe("parent");
    });

    it("a task created with an assignee also fires task.assigned", () => {
      const events = deriveTaskWorkflowEvents(
        { kind: "created", task: snapshot({ assigneeId: "u5", sectionId: null }), actorId: "u1" },
        ids(),
      );
      expect(events.map((e) => e.type)).toEqual(["task.created", "task.assigned"]);
      expect(events[1]?.after?.["assigneeId"]).toBe("u5");
      expect(events[1]?.before).toBeUndefined();
    });

    it("a task created without an assignee does not fire task.assigned", () => {
      expect(types({ kind: "created", task: snapshot({ assigneeId: null }), actorId: null })).not.toContain(
        "task.assigned",
      );
    });

    it("a task without a section does not fire task.entered_section", () => {
      expect(types({ kind: "created", task: snapshot({ sectionId: null }), actorId: null })).toEqual(["task.created"]);
    });
  });

  describe("updated", () => {
    const before = snapshot();

    it("a status change fires task.status_changed with before, after and changed", () => {
      const after = snapshot({ status: "in_progress" });
      const events = deriveTaskWorkflowEvents(
        { kind: "updated", task: after, before, changed: ["status"], changes: { status: "in_progress" }, actorId: "u2" },
        ids(),
      );
      expect(events.map((e) => e.type)).toEqual(["task.status_changed"]);
      expect(events[0]?.before?.["status"]).toBe("todo");
      expect(events[0]?.after?.["status"]).toBe("in_progress");
      expect(events[0]?.changed).toEqual(["status"]);
      expect(events[0]?.actorId).toBe("u2");
    });

    it("a status that becomes done also fires task.completed", () => {
      const events = types({
        kind: "updated",
        task: snapshot({ status: "done" }),
        before,
        changed: ["status"],
        changes: { status: "done" },
        actorId: null,
      });
      expect(events).toEqual(["task.status_changed", "task.completed"]);
    });

    it("a status change to a non-done value does not fire task.completed", () => {
      expect(
        types({
          kind: "updated",
          task: snapshot({ status: "in_review" }),
          before,
          changed: ["status"],
          changes: {},
          actorId: null,
        }),
      ).toEqual(["task.status_changed"]);
    });

    it("a status that becomes completed (any case, or completed) fires task.completed", () => {
      expect(
        types({
          kind: "updated",
          task: snapshot({ status: "completed" }),
          before,
          changed: ["status"],
          changes: {},
          actorId: null,
        }),
      ).toEqual(["task.status_changed", "task.completed"]);
      expect(
        types({
          kind: "updated",
          task: snapshot({ status: "DONE" }),
          before,
          changed: ["status"],
          changes: {},
          actorId: null,
        }),
      ).toEqual(["task.status_changed", "task.completed"]);
    });

    it("a status that moves between two completed values does not fire task.completed again", () => {
      expect(
        types({
          kind: "updated",
          task: snapshot({ status: "completed" }),
          before: snapshot({ status: "done" }),
          changed: ["status"],
          changes: {},
          actorId: null,
        }),
      ).toEqual(["task.status_changed"]);
    });

    it("a status that leaves a completed state does not fire task.completed", () => {
      expect(
        types({
          kind: "updated",
          task: snapshot({ status: "todo" }),
          before: snapshot({ status: "done" }),
          changed: ["status"],
          changes: {},
          actorId: null,
        }),
      ).toEqual(["task.status_changed"]);
    });

    it("an assignee set to a person fires task.assigned", () => {
      const events = deriveTaskWorkflowEvents(
        {
          kind: "updated",
          task: snapshot({ assigneeId: "u5" }),
          before,
          changed: ["assigneeId"],
          changes: { assigneeId: "u5" },
          actorId: null,
        },
        ids(),
      );
      expect(events.map((e) => e.type)).toEqual(["task.assigned"]);
      expect(events[0]?.after?.["assigneeId"]).toBe("u5");
    });

    it("an unassignment does not fire task.assigned", () => {
      const withAssignee = snapshot({ assigneeId: "u5" });
      expect(
        types({
          kind: "updated",
          task: snapshot({ assigneeId: null }),
          before: withAssignee,
          changed: ["assigneeId"],
          changes: { assigneeId: null },
          actorId: null,
        }),
      ).toEqual([]);
    });

    it("a priority change fires task.priority_changed", () => {
      expect(
        types({
          kind: "updated",
          task: snapshot({ priority: "HIGH" }),
          before,
          changed: ["priority"],
          changes: { priority: "HIGH" },
          actorId: null,
        }),
      ).toEqual(["task.priority_changed"]);
    });

    it("a due date change fires task.due_date_changed with ISO dates", () => {
      const due = new Date("2026-12-20T09:00:00.000Z");
      const events = deriveTaskWorkflowEvents(
        {
          kind: "updated",
          task: snapshot({ dueDate: due }),
          before,
          changed: ["dueDate"],
          changes: { dueDate: due.toISOString() },
          actorId: null,
        },
        ids(),
      );
      expect(events.map((e) => e.type)).toEqual(["task.due_date_changed"]);
      expect(events[0]?.after?.["dueDate"]).toBe("2026-12-20T09:00:00.000Z");
    });

    it("a section change into a section fires task.entered_section", () => {
      expect(
        types({
          kind: "updated",
          task: snapshot({ sectionId: "s2" }),
          before,
          changed: ["sectionId"],
          changes: { sectionId: "s2" },
          actorId: null,
        }),
      ).toEqual(["task.entered_section"]);
    });

    it("a title-only edit fires nothing", () => {
      expect(
        types({
          kind: "updated",
          task: snapshot({ title: "Renamed" }),
          before,
          changed: ["title"],
          changes: { title: "Renamed" },
          actorId: null,
        }),
      ).toEqual([]);
    });

    it("several changed fields fire one event each, in a fixed order", () => {
      expect(
        types({
          kind: "updated",
          task: snapshot({ status: "done", priority: "HIGH", assigneeId: "u5" }),
          before,
          changed: ["status", "priority", "assigneeId"],
          changes: {},
          actorId: null,
        }),
      ).toEqual(["task.status_changed", "task.completed", "task.assigned", "task.priority_changed"]);
    });
  });

  describe("moved", () => {
    const before = snapshot();

    it("a move to another section fires task.moved and task.entered_section", () => {
      const events = deriveTaskWorkflowEvents(
        {
          kind: "moved",
          task: snapshot({ sectionId: "s2" }),
          before,
          changed: ["sectionId"],
          sortOrder: 3,
          actorId: "u1",
        },
        ids(),
      );
      expect(events.map((e) => e.type)).toEqual(["task.moved", "task.entered_section"]);
      expect(events[0]?.before?.["sectionId"]).toBe("s1");
      expect(events[0]?.after?.["sectionId"]).toBe("s2");
      expect(events[0]?.changed).toEqual(["sectionId"]);
    });

    it("a move to another project with no section fires task.moved only", () => {
      expect(
        types({
          kind: "moved",
          task: snapshot({ projectId: "p2", sectionId: null }),
          before,
          changed: ["projectId", "sectionId"],
          sortOrder: 0,
          actorId: null,
        }),
      ).toEqual(["task.moved"]);
    });

    it("a move to another project's section fires both", () => {
      expect(
        types({
          kind: "moved",
          task: snapshot({ projectId: "p2", sectionId: "s9" }),
          before,
          changed: ["projectId", "sectionId"],
          sortOrder: 0,
          actorId: null,
        }),
      ).toEqual(["task.moved", "task.entered_section"]);
    });

    it("a reorder inside the same section and project is not a move", () => {
      expect(
        types({
          kind: "moved",
          task: snapshot(),
          before,
          changed: [],
          sortOrder: 7,
          actorId: null,
        }),
      ).toEqual([]);
    });
  });

  describe("deleted", () => {
    it("fires task.deleted with the task's last state", () => {
      const events = deriveTaskWorkflowEvents(
        { kind: "deleted", task: snapshot({ title: "Gone" }), actorId: "u1" },
        ids(),
      );
      expect(events.map((e) => e.type)).toEqual(["task.deleted"]);
      expect(events[0]?.after?.["title"]).toBe("Gone");
      expect(events[0]?.item).toEqual({ kind: "task", id: "t1" });
    });
  });

  it("gives every event a fresh id, by default a uuid", () => {
    const events = deriveTaskWorkflowEvents({ kind: "created", task: snapshot(), actorId: null });
    const eventIds = events.map((e) => e.eventId);
    expect(new Set(eventIds).size).toBe(eventIds.length);
    for (const id of eventIds) {
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    }
  });
});

/** Where the event goes: the project, and the people the task is assigned to. */
const ABOUT = { projectId: "p1", taskIds: ["t1"] };

/** A socket service that records its emits, and can be made to throw. */
class RecordingSocket extends SocketService {
  readonly calls: unknown[][] = [];
  constructor(private readonly shouldThrow = false) {
    super({} as Server);
  }
  override emitToProject(
    _workspaceId: string,
    about: { projectId: string; taskIds?: readonly string[] },
    event: string,
    payload: unknown,
    excludeSocketId?: string,
  ): void {
    if (this.shouldThrow) throw new Error("socket down");
    this.calls.push([about, event, payload, excludeSocketId]);
  }
}

describe("publishTaskChange", () => {
  const prisma = {} as PrismaClient;
  const before = snapshot();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getRealtimeSocketService).mockReturnValue(undefined);
  });

  it("sends the socket event (sender excluded), the outbound event and the workflow events", async () => {
    const socket = new RecordingSocket();
    vi.mocked(getRealtimeSocketService).mockReturnValue(socket);
    const task = snapshot({ status: "done" });
    const change: TaskChange = {
      kind: "updated",
      task,
      before,
      changed: ["status"],
      changes: { status: "done" },
      actorId: "u1",
    };

    await publishTaskChange(prisma, change, { senderSocketId: "sock-7" });

    expect(socket.calls).toEqual([[ABOUT, "task:updated", { taskId: "t1", changes: { status: "done" } }, "sock-7"]]);

    expect(vi.mocked(emitEvent).mock.calls.map((c) => c[2])).toEqual(["task.updated", "task.completed"]);
    expect(vi.mocked(emitEvent).mock.calls[0]?.[1]).toBe("ws1");

    expect(vi.mocked(publishWorkflowEvents)).toHaveBeenCalledTimes(1);
    const [, events, origin] = vi.mocked(publishWorkflowEvents).mock.calls[0] ?? [];
    expect(Array.isArray(events) ? events.map((e) => e.type) : []).toEqual(["task.status_changed", "task.completed"]);
    expect(origin).toBeUndefined();
  });

  it("passes the origin to the workflow publisher", async () => {
    const origin = { workflowId: "wf1", ruleId: "r1", runId: "run1", chain: ["wf1"], depth: 1 };
    await publishTaskChange(prisma, { kind: "deleted", task: snapshot(), actorId: null }, { origin });
    expect(vi.mocked(publishWorkflowEvents).mock.calls[0]?.[2]).toEqual(origin);
  });

  it("a moved task sends task:moved with the real fromSection and no outbound event", async () => {
    const socket = new RecordingSocket();
    vi.mocked(getRealtimeSocketService).mockReturnValue(socket);
    await publishTaskChange(prisma, {
      kind: "moved",
      task: snapshot({ sectionId: "s2" }),
      before,
      changed: ["sectionId"],
      sortOrder: 4,
      actorId: null,
    });
    expect(socket.calls).toEqual([
      [ABOUT, "task:moved", { taskId: "t1", fromSection: "s1", toSection: "s2", sortOrder: 4 }, undefined],
    ]);
    expect(vi.mocked(emitEvent)).not.toHaveBeenCalled();
  });

  it("a deleted task sends task:deleted and task.deleted with the outbound payload", async () => {
    const socket = new RecordingSocket();
    vi.mocked(getRealtimeSocketService).mockReturnValue(socket);
    await publishTaskChange(prisma, { kind: "deleted", task: snapshot(), actorId: null });
    expect(socket.calls).toEqual([[ABOUT, "task:deleted", { taskId: "t1", projectId: "p1" }, undefined]]);
    expect(vi.mocked(emitEvent).mock.calls[0]).toEqual([prisma, "ws1", "task.deleted", { id: "t1", projectId: "p1" }]);
  });

  it("a throwing socket sink is reported and the other two sinks still run", async () => {
    vi.mocked(getRealtimeSocketService).mockReturnValue(new RecordingSocket(true));

    // The workflow sink is stubbed here, so its result is the empty one (delta 05b).
    await expect(
      publishTaskChange(prisma, { kind: "created", task: snapshot(), actorId: null }),
    ).resolves.toEqual({ enqueued: 0, chainStopped: [] });

    expect(vi.mocked(reportError)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(reportError).mock.calls[0]?.[1]).toMatchObject({ tags: { sink: "socket" } });
    expect(vi.mocked(emitEvent)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(publishWorkflowEvents)).toHaveBeenCalledTimes(1);
  });

  it("returns the workflow publisher's result, chain stops included", async () => {
    const chainStopped = [{ ruleId: "r9", reason: "depth" as const }];
    vi.mocked(publishWorkflowEvents).mockResolvedValueOnce({ enqueued: 2, chainStopped });

    const result = await publishTaskChange(prisma, { kind: "created", task: snapshot(), actorId: null });

    expect(result).toEqual({ enqueued: 2, chainStopped });
  });

  it("returns zeros when the workflow sink fails", async () => {
    vi.mocked(publishWorkflowEvents).mockRejectedValueOnce(new Error("queue down"));

    const result = await publishTaskChange(prisma, { kind: "created", task: snapshot(), actorId: null });

    expect(result).toEqual({ enqueued: 0, chainStopped: [] });
  });

  it("a throwing workflow sink is reported and the call still resolves", async () => {
    vi.mocked(publishWorkflowEvents).mockRejectedValueOnce(new Error("queue down"));

    await expect(
      publishTaskChange(prisma, { kind: "created", task: snapshot(), actorId: null }),
    ).resolves.toEqual({ enqueued: 0, chainStopped: [] });

    expect(vi.mocked(reportError).mock.calls[0]?.[1]).toMatchObject({ tags: { sink: "workflow" } });
    expect(vi.mocked(emitEvent)).toHaveBeenCalledTimes(1);
  });
});

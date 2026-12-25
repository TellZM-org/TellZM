import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../routes/__tests__/closed-project-world.js";
import { createComment, updateComment } from "../comment.service.js";
import { deleteAttachment } from "../file-upload.service.js";
import { dispatchNotification } from "../notification-dispatcher.service.js";
import { reopenTaskWithReason } from "../process/error-log.service.js";
import { listWorkspaceRules, updateRule } from "../recurring.service.js";
import { notifyTaskWatchers, watchTask } from "../task-watcher.service.js";
import { getUserTimeEntries } from "../time-tracking.service.js";

// People and lists around a task (spec 086): who may watch and be mentioned, time entries, recurring rules, files.

vi.mock("../workflow/events.js", () => ({ publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })) }));
vi.mock("../notification-dispatcher.service.js", () => ({
  dispatchNotification: vi.fn(async () => ({ channelsAttempted: [], channelsSent: [], channelsSkipped: [], channelsFailed: [] })),
}));
vi.mock("../../lib/recurring-scheduler.js", async (original) => ({
  ...(await original<typeof import("../../lib/recurring-scheduler.js")>()),
  scheduleNextRun: vi.fn(async () => undefined),
  cancelScheduledRun: vi.fn(async () => undefined),
  recurringTasksQueue: { getJob: vi.fn(async () => ({})) },
}));

let w: ClosedProjectWorld;
let lena: string;
beforeEach(async () => {
  w = await closedProjectWorld();
  lena = w.lena.id;
  vi.mocked(dispatchNotification).mockClear();
});
const told = () => vi.mocked(dispatchNotification).mock.calls.map(([, notice]) => notice.userId).sort();
const mentioning = (...userIds: string[]) => ({
  type: "doc",
  content: [{ type: "paragraph", content: userIds.map((id) => ({ type: "mention", attrs: { kind: "user", id, label: "Name" } })) }],
});

describe("watchers", () => {
  it("somebody the task is closed to cannot be added; an assigned task has its assignee", async () => {
    const olaf = w.olaf.id;
    expect(await watchTask(prisma, w.c.taskId, olaf, lena)).toMatchObject({ error: "CANNOT_SEE_TASK" });
    expect(await watchTask(prisma, w.a.taskId, olaf, w.nils.id)).toMatchObject({ error: "CANNOT_SEE_TASK" });
    expect(await watchTask(prisma, w.assignedId, olaf, lena)).toMatchObject({ data: { userId: lena } });
  });

  it("hear of a change only while the task is open to them", async () => {
    await prisma.taskWatcher.createMany({ data: [w.lena, w.tarek, w.nils].map(({ id }) => ({ taskId: w.c.taskId, userId: id })) });
    await notifyTaskWatchers(prisma, { taskId: w.c.taskId, actorId: w.olaf.id, changes: [{ kind: "status", to: "done" }] });
    expect(told()).toEqual([w.tarek.id]);
  });
});

describe("mentions", () => {
  it("the comment is saved, and the answer names the members who were not told", async () => {
    const stranger = await prisma.user.create({ data: { clerkId: "c_stranger", email: "stranger@example.test", name: "Stranger" } });
    const made = await createComment(prisma, w.c.taskId, w.olaf.id, mentioning(lena, w.tarek.id, stranger.id));
    if ("error" in made) throw new Error(made.message);
    expect(made.data.notTold).toEqual([{ id: lena, name: "Lena" }]);
    expect(told()).toEqual([w.tarek.id]);
    const edited = await updateComment(prisma, made.data.id, w.olaf.id, mentioning(lena, w.nils.id));
    expect(edited).toMatchObject({ data: { notTold: [{ id: w.nils.id, name: "Nils" }] } });
  });
});

describe("lists of a person", () => {
  it("one's own time entries follow the task", async () => {
    for (const taskId of [w.a.taskId, w.c.taskId, w.assignedId]) await prisma.timeEntry.create({ data: { taskId, userId: lena, duration: 5 } });
    const listed = await getUserTimeEntries(prisma, lena, w.workspaceId);
    if ("error" in listed) throw new Error(listed.message);
    expect(listed.data.map((entry) => entry.taskId).sort()).toEqual([w.a.taskId, w.assignedId].sort());
  });

  it("recurring rules show their open tasks", async () => {
    // One task of the rule of A has moved to C.
    await prisma.task.update({ where: { id: w.c.childId }, data: { recurringRuleId: w.a.ruleId } });
    const rules = await listWorkspaceRules(prisma, w.workspaceId, lena);
    expect(rules).toMatchObject({ data: [{ id: w.a.ruleId, tasks: [{ title: "ZZOPEN second" }] }] });
    expect(JSON.stringify([rules, await updateRule(prisma, w.a.secondId, lena, { interval: 2 })])).not.toContain("ZZCLOSED");
    expect(await listWorkspaceRules(prisma, w.workspaceId, w.tarek.id)).toMatchObject({ data: { length: 3 } });
  });
});

describe("a closed task", () => {
  it("keeps its files and stays done, for whoever cannot open it", async () => {
    await prisma.attachment.update({ where: { id: w.c.fileId }, data: { uploadedBy: lena } });
    expect(await deleteAttachment(prisma, lena, w.c.fileId)).toEqual({ error: "NOT_FOUND", message: "Attachment not found" });
    expect(await deleteAttachment(prisma, lena, "invented")).toEqual({ error: "NOT_FOUND", message: "Attachment not found" });
    expect(await deleteAttachment(prisma, w.gina.id, w.a.fileId)).toMatchObject({ error: "FORBIDDEN" });
    await prisma.task.updateMany({ where: { id: { in: [w.c.taskId, w.a.taskId] } }, data: { status: "done" } });
    expect(await reopenTaskWithReason(prisma, w.c.taskId, lena, "MISSING_STEP", undefined)).toEqual({ error: "NOT_FOUND", message: "Task not found" });
    expect(await reopenTaskWithReason(prisma, w.a.taskId, lena, "MISSING_STEP", undefined)).toHaveProperty("data");
  });
});

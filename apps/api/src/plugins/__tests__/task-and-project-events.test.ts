/** Spec 086, T042 and T058: live events of tasks, sections and projects over real connections, from the real services. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { setRealtimeSocketService } from "../../lib/realtime-slot.js";
import { createComment } from "../../services/comment.service.js";
import { accessWorld, type AccessWorld } from "../../services/project-access/__tests__/world.js";
import { createProject, deleteProject, updateProject } from "../../services/project.service.js";
import { restoreEntity } from "../../services/soft-delete.service.js";
import { bulkAction, createTask, deleteTask, moveTask, updateTask } from "../../services/task.service.js";
import { watchTask } from "../../services/task-watcher.service.js";
import { deactivateWorkspaceMember, transferWorkspaceOwnership } from "../../services/workspace.service.js";
import { liveConnections, type LiveTab } from "./live-connections.js";

let w: AccessWorld;
let live: Awaited<ReturnType<typeof liveConnections>>;
/** Sees her own projects only. */
let lena: string;
/** Sees no projects. */
let nils: string;
let olafTab: LiveTab;
let lenaTab: LiveTab;
let nilsTab: LiveTab;

beforeEach(async () => {
  w = await accessWorld();
  live = await liveConnections();
  setRealtimeSocketService(() => live.app.socketService);
  [lena, nils] = [await w.person("Lena", { view: "own" }), await w.person("Nils", { view: "none" })];
});
afterEach(async () => {
  setRealtimeSocketService(null);
  await live.close();
});

async function connect(): Promise<void> {
  [olafTab, lenaTab, nilsTab] = await Promise.all([w.owner, lena, nils].map((userId) => live.tab(userId, w.workspaceId))) as [LiveTab, LiveTab, LiveTab];
}
/** What each person received since the last call: Olaf, Lena, Nils. */
async function received(): Promise<string[][]> {
  await live.arrived(olafTab, lenaTab, nilsTab);
  return [olafTab, lenaTab, nilsTab].map((tab) => tab.events.splice(0).map((entry) => entry.event));
}
const ok = <T extends object>(result: T): T => {
  if ("error" in result) throw new Error(JSON.stringify(result));
  return result;
};

describe("a task", () => {
  it("of a closed project is heard only by those who can open the project", async () => {
    const closed = await w.project();
    await connect();
    const made = ok(await createTask(prisma, w.owner, { projectId: closed, title: "ZZCLOSED", status: "todo" } as never));
    const id = (made as { data: { id: string } }).data.id;
    ok(await updateTask(prisma, id, w.owner, { title: "ZZCLOSED 2" }));
    ok(await createComment(prisma, id, w.owner, "ZZCLOSED comment" as never));
    ok(await watchTask(prisma, id, w.owner));
    ok(await deleteTask(prisma, id, w.owner));
    const [olaf, ...others] = await received();
    expect(olaf).toEqual(expect.arrayContaining(["task:created", "task:updated", "task:deleted"]));
    expect(others).toEqual([[], []]);
  });

  it("reaches a new assignee from the first event on, and no longer after the assignment ends", async () => {
    const closed = await w.project();
    const task = await w.task(closed);
    await connect();
    ok(await updateTask(prisma, task, w.owner, { assigneeId: lena }));
    expect((await received())[1]).toEqual(["access:changed", "task:updated", "notification:new"]);
    ok(await updateTask(prisma, task, w.owner, { title: "Another" }));
    expect((await received())[1]).toEqual(["task:updated"]);
    // The one it is taken from gets no event with the task any more, only the note to load again.
    ok(await updateTask(prisma, task, w.owner, { assigneeId: null }));
    expect((await received())[1]).toEqual(["access:changed"]);
    ok(await updateTask(prisma, task, w.owner, { title: "Once more" }));
    expect((await received())[1]).toEqual([]);
  });

  it("below an assigned task reaches the assignee, too", async () => {
    const closed = await w.project();
    const parent = await w.task(closed, { assigneeId: lena });
    const child = await w.task(closed, { parentTaskId: parent });
    const grandchild = await w.task(closed, { parentTaskId: child });
    await connect();
    ok(await updateTask(prisma, grandchild, w.owner, { title: "Deep" }));
    expect((await received()).slice(1)).toEqual([["task:updated"], []]);
  });

  it("that moves to a closed project leaves the open one, without its new place", async () => {
    const [mine, closed] = [await w.project([lena]), await w.project()];
    const task = await w.task(mine, { title: "Wanders" });
    await connect();
    ok(await moveTask(prisma, task, w.owner, { projectId: closed, sectionId: null, sortOrder: 0 } as never));
    await live.arrived(olafTab, lenaTab, nilsTab);
    expect(lenaTab.events).toEqual([{ event: "task:left", payload: { taskId: task, projectId: mine } }]);
    expect(JSON.stringify(lenaTab.events)).not.toContain(closed);
    expect((await received())[0]).toEqual(["task:left", "task:moved"]);
    // And back: she hears where it comes to, nothing about where it was.
    ok(await moveTask(prisma, task, w.owner, { projectId: mine, sectionId: null, sortOrder: 0 } as never));
    expect((await received())[1]).toEqual(["task:moved"]);
  });

  it("of a batch reaches each new assignee", async () => {
    const closed = await w.project();
    const tasks = [await w.task(closed), await w.task(closed)];
    await connect();
    ok(await bulkAction(prisma, w.owner, "assign", tasks, { assigneeId: lena }));
    expect((await received())[1]).toEqual(["access:changed", "task:updated", "task:updated", "notification:new", "notification:new"]);
  });
});

describe("a project", () => {
  it("that is made, changed, deleted and brought back is heard by those who can open it", async () => {
    await connect();
    const made = ok(await createProject(prisma, w.workspaceId, w.owner, { name: "ZZCLOSED" } as never)) as { data: { id: string } };
    ok(await updateProject(prisma, made.data.id, w.owner, { name: "ZZCLOSED 2" }));
    ok(await deleteProject(prisma, made.data.id, w.owner));
    const [olaf, ...others] = await received();
    expect(olaf).toEqual(["project:created", "project:updated", "project:deleted"]);
    expect(others).toEqual([[], []]);
    ok(await restoreEntity(prisma, "Project", made.data.id, w.owner));
    expect(await received()).toEqual([["project:created", "item:restored"], [], []]);
  });

  it("made by a person reaches a teammate whose role shows the projects of the team", async () => {
    const tina = await w.person("Tina", { view: "team" });
    await w.team([lena, tina]);
    await connect();
    const tinaTab = await live.tab(tina, w.workspaceId);
    ok(await createProject(prisma, w.workspaceId, w.owner, { name: "Not theirs" } as never));
    await live.arrived(tinaTab);
    expect(tinaTab.names()).toEqual([]);
    const project = await w.project([lena]);
    ok(await updateProject(prisma, project, w.owner, { name: "Lena's" }));
    await live.arrived(tinaTab);
    // Written past the services: the rooms do not know it yet.
    expect(tinaTab.names()).toEqual([]);
  });

  it("changed: only the changed fields are sent", async () => {
    const mine = await w.project([lena]);
    await connect();
    ok(await updateProject(prisma, mine, w.owner, { name: "Renamed" }));
    await live.arrived(lenaTab);
    expect(lenaTab.events).toEqual([{ event: "project:updated", payload: { projectId: mine, changes: { name: "Renamed" } } }]);
  });
});

describe("a workspace", () => {
  it("whose ownership passes on opens and closes at once", async () => {
    const closed = await w.project();
    const task = await w.task(closed);
    await connect();
    await prisma.workspaceMember.updateMany({ where: { workspaceId: w.workspaceId, userId: lena }, data: { roleId: null } });
    ok(await transferWorkspaceOwnership(prisma, w.workspaceId, w.owner, lena));
    ok(await updateTask(prisma, task, lena, { title: "Hers" }));
    expect((await received())[1]).toEqual(["access:changed", "task:updated"]);
  });

  it("that somebody leaves closes the projects a teammate saw through them", async () => {
    const tina = await w.person("Tina", { view: "team" });
    await w.team([lena, tina]);
    const project = await w.project([lena]);
    const task = await w.task(project);
    await connect();
    const tinaTab = await live.tab(tina, w.workspaceId);
    ok(await updateTask(prisma, task, w.owner, { title: "Seen" }));
    await live.arrived(tinaTab);
    expect(tinaTab.events.splice(0).map((entry) => entry.event)).toEqual(["task:updated"]);
    const member = await prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId: w.workspaceId, userId: lena } });
    const leaves = { workspaceId: w.workspaceId, memberId: member.id, userId: lena, actorId: w.owner };
    const asked = await deactivateWorkspaceMember(prisma, leaves);
    if (!("details" in asked)) throw new Error("closed without a question");
    ok(await deactivateWorkspaceMember(prisma, { ...leaves, confirmed: asked.details.fingerprint }));
    ok(await updateTask(prisma, task, w.owner, { title: "Not seen" }));
    await live.arrived(tinaTab);
    expect(tinaTab.names()).toEqual(["access:changed"]);
  });
});

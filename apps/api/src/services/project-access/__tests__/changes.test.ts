/** Spec 086, T057: a change of access reaches open screens: live updates begin and end, and the screen is told. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { liveConnections } from "../../../plugins/__tests__/live-connections.js";
import { setAccessChangedHooks } from "../../page/live/access-notify.js";
import { projectAccessChanged } from "../index.js";
import { accessWorld, type AccessWorld } from "./world.js";

let w: AccessWorld;
let lena: string;
let live: Awaited<ReturnType<typeof liveConnections>>;
beforeEach(async () => {
  w = await accessWorld();
  lena = await w.person("Lena", { view: "own" });
  live = await liveConnections({ projectRoomSweepMs: 60_000 });
});
afterEach(() => live.close());

const about = (projectId: string, event: string, taskIds: string[] = []): void =>
  live.app.socketService?.emitToProject(w.workspaceId, { projectId, taskIds }, event, {});
const add = (projectId: string) => prisma.projectMember.create({ data: { projectId, userId: lena, role: "MEMBER" } });
const remove = (projectId: string) => prisma.projectMember.deleteMany({ where: { projectId, userId: lena } });

it("opens and closes a project in all tabs of the person, before the next event, and tells them", async () => {
  const project = await w.project();
  const tabs = [await live.tab(lena, w.workspaceId), await live.tab(lena, w.workspaceId)];
  const owner = await live.tab(w.owner, w.workspaceId);

  await add(project);
  await projectAccessChanged({ workspaceId: w.workspaceId });
  about(project, "t:open");
  await remove(project);
  await projectAccessChanged({ workspaceId: w.workspaceId, userIds: [lena] });
  about(project, "t:closed");
  await live.arrived(...tabs, owner);

  for (const tab of tabs) expect(tab.names()).toEqual(["access:changed", "t:open", "access:changed"]);
  expect(tabs[0]!.events[0]?.payload).toEqual({ workspaceId: w.workspaceId });
  // Nothing changed for the owner, so their screens do not load again.
  expect(owner.names()).toEqual(["t:open", "t:closed"]);
});

it("a new assignee gets the event of their own assignment", async () => {
  const project = await w.project();
  const task = await w.task(project);
  const tab = await live.tab(lena, w.workspaceId);
  await prisma.task.update({ where: { id: task }, data: { assigneeId: lena } });
  await projectAccessChanged({ workspaceId: w.workspaceId, userIds: [lena, null] });
  about(project, "task:updated", [task]);
  await live.arrived(tab);
  expect(tab.names()).toEqual(["access:changed", "task:updated"]);
});

it("the live pages of the person are asked again", async () => {
  const user = vi.fn();
  setAccessChangedHooks({ user });
  const project = await w.project([lena]);
  await live.tab(lena, w.workspaceId);
  await remove(project);
  await projectAccessChanged({ workspaceId: w.workspaceId });
  expect(user).toHaveBeenCalledWith(lena);
  setAccessChangedHooks(null);
});

it("a change that nobody reported is found by the regular check", async () => {
  await live.close();
  live = await liveConnections({ projectRoomSweepMs: 100 });
  const project = await w.project([lena]);
  const tab = await live.tab(lena, w.workspaceId);
  await remove(project);
  await expect.poll(() => tab.names(), { timeout: 5_000 }).toEqual(["access:changed"]);
  about(project, "t:closed");
  await live.arrived(tab);
  expect(tab.names()).toEqual(["access:changed"]);
});

it("a change while the connection is being made is not lost", async () => {
  const project = await w.project([lena]);
  const connecting = live.tab(lena, w.workspaceId);
  await remove(project);
  await projectAccessChanged({ workspaceId: w.workspaceId });
  const tab = await connecting;
  await projectAccessChanged({ workspaceId: w.workspaceId });
  tab.events.length = 0;
  about(project, "t:closed");
  await live.arrived(tab);
  expect(tab.names()).toEqual([]);
});

it("never fails the change it follows", async () => {
  vi.spyOn(prisma.workspaceMember, "findMany").mockRejectedValueOnce(new Error("database"));
  await live.tab(w.owner, w.workspaceId).catch(() => undefined);
  await expect(projectAccessChanged({ workspaceId: w.workspaceId })).resolves.toBeUndefined();
  vi.restoreAllMocks();
});

/** Spec 086, T041: live updates of a project reach the people who can open it, over real connections. */
import { afterEach, beforeEach, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { projectAccessChanged } from "../../services/project-access/index.js";
import { accessWorld, type AccessWorld } from "../../services/project-access/__tests__/world.js";
import { liveConnections } from "./live-connections.js";

let w: AccessWorld;
let live: Awaited<ReturnType<typeof liveConnections>>;
beforeEach(async () => {
  w = await accessWorld();
  live = await liveConnections();
});
afterEach(() => live.close());

it("an event about a project goes to the people who can open it, once to each tab", async () => {
  const lena = await w.person("Lena", { view: "own" });
  const tarek = await w.person("Tarek", { view: "workspace" });
  const nils = await w.person("Nils", { view: "none" });
  const [mine, closed] = [await w.project([lena]), await w.project()];
  const [owner, lenaOne, lenaTwo, tarekTab, nilsTab] = await Promise.all(
    [w.owner, lena, lena, tarek, nils].map((userId) => live.tab(userId, w.workspaceId)),
  );
  const tabs = [owner!, lenaOne!, lenaTwo!, tarekTab!, nilsTab!];

  live.app.socketService?.emitToProject(w.workspaceId, { projectId: mine }, "t:mine", {});
  live.app.socketService?.emitToProject(w.workspaceId, { projectId: closed }, "t:closed", {});
  live.app.socketService?.emitToWorkspace(w.workspaceId, "base:all", {});
  await live.arrived(...tabs);

  expect(tabs.map((tab) => tab.names())).toEqual([
    ["t:mine", "t:closed", "base:all"],
    ["t:mine", "base:all"],
    ["t:mine", "base:all"],
    ["t:mine", "t:closed", "base:all"],
    ["base:all"],
  ]);
});

it("an assigned task of a closed project keeps its updates, with the tasks below it, and nothing else of the project", async () => {
  const lena = await w.person("Lena", { view: "own" });
  const nils = await w.person("Nils", { view: "none" });
  const closed = await w.project();
  const assigned = await w.task(closed, { assigneeId: lena });
  await w.task(closed, { assigneeId: nils });
  const [lenaTab, nilsTab] = [await live.tab(lena, w.workspaceId), await live.tab(nils, w.workspaceId)];
  const child = await w.task(closed, { parentTaskId: assigned });
  const other = await w.task(closed);

  const send = (taskIds: string[], event: string): void =>
    live.app.socketService?.emitToProject(w.workspaceId, { projectId: closed, taskIds }, event, {});
  send([assigned], "t:assigned");
  send([child, assigned], "t:below");
  send([other], "t:other");
  await live.arrived(lenaTab, nilsTab);

  expect([lenaTab.names(), nilsTab.names()]).toEqual([["t:assigned", "t:below"], []]);
});

it("the ping of a client does not tell the workspace which task is open", async () => {
  const lena = await w.person("Lena", { view: "own" });
  const seen: unknown[] = [];
  const tab = await live.tab(w.owner, w.workspaceId);
  const { clerkId } = await prisma.user.findUniqueOrThrow({ where: { id: lena } });
  const { io } = await import("socket.io-client");
  const address = live.app.server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  const listener = io(`http://127.0.0.1:${address.port}`, { auth: { token: clerkId }, query: { workspaceId: w.workspaceId }, transports: ["websocket"], forceNew: true });
  listener.on("presence:update", (payload: unknown) => seen.push(payload));
  await new Promise<void>((resolve) => listener.on("connect", resolve));
  const pinger = io(`http://127.0.0.1:${address.port}`, { auth: { token: clerkId }, query: { workspaceId: w.workspaceId }, transports: ["websocket"], forceNew: true });
  pinger.emit("presence:ping", { view: "board", taskId: "closed-task" });
  await expect.poll(() => seen).toContainEqual({ userId: lena, view: "board" });
  expect(JSON.stringify(seen)).not.toContain("closed-task");
  listener.disconnect();
  pinger.disconnect();
  tab.close();
});

it("a board on a page of a project closes with the project, for the person who had it open", async () => {
  const lena = await w.person("Lena", { view: "own" });
  const projectId = await w.project([lena]);
  const page = await prisma.page.create({ data: { workspaceId: w.workspaceId, projectId, ownerId: w.owner, title: "Plan" } });
  const board = { workspaceId: w.workspaceId, kind: "diagram", title: "Board", ownerId: w.owner, homePageId: page.id };
  const { id: whiteboardId } = await prisma.whiteboard.create({ data: board });
  const [ownerTab, lenaTab] = [await live.tab(w.owner, w.workspaceId), await live.tab(lena, w.workspaceId)];
  for (const tab of [ownerTab, lenaTab]) expect(await tab.ask("whiteboard:join", { whiteboardId })).toBe(true);
  const room = `whiteboard:${whiteboardId}`;
  const inRoom = () => live.app.socketService?.["io"].sockets.adapter.rooms.get(room)?.size;
  expect(inRoom()).toBe(2);

  await prisma.projectMember.deleteMany({ where: { projectId, userId: lena } });
  await projectAccessChanged({ workspaceId: w.workspaceId, userIds: [lena] });
  await expect.poll(inRoom, { timeout: 4_000 }).toBe(1);
  live.app.socketService?.["io"].to(room).emit("t:after", {});
  await live.arrived(ownerTab, lenaTab);
  expect([ownerTab.names().includes("t:after"), lenaTab.names().includes("t:after")]).toEqual([true, false]);
});

it("a changed role reaches open screens, also when no project opens or closes", async () => {
  const lena = await w.person("Lena", { view: "workspace" });
  await w.project([lena]);
  const tab = await live.tab(lena, w.workspaceId);
  await projectAccessChanged({ workspaceId: w.workspaceId });
  await live.arrived(tab);
  expect(tab.names()).toEqual([]);
  await projectAccessChanged({ workspaceId: w.workspaceId, rights: true });
  await live.arrived(tab);
  expect(tab.names()).toEqual(["access:changed"]);
});

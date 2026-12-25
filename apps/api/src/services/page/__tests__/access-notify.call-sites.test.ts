/**
 * Spec 079, task 9 (fix round 1): every write that can change who may see or edit a page tells the
 * page room through the access hooks, after the write, once per page or user. The room's own
 * reaction is tested with real sockets in plugins/__tests__/socket-page-room.authz.test.ts; this file
 * covers the call sites the sockets test does not drive.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { setAccessChangedHooks } from "../live/access-notify.js";
import { deletePage, movePage, restorePage } from "../page.service.js";
import { transferWorkspaceOwnership, leaveWorkspace } from "../../workspace.service.js";
import { assignRoleToMember } from "../../role.service.js";
import { deleteApp } from "../../apps/app.service.js";

let world: TwoWorkspaceWorld;
let pages: string[] = [];
let users: string[] = [];

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  pages = [];
  users = [];
  setAccessChangedHooks({
    page: (id) => void pages.push(id),
    user: (id) => void users.push(id),
  });
});

afterEach(() => {
  setAccessChangedHooks(null);
});

const newPage = (title: string, parentPageId?: string) =>
  prisma.page.create({ data: { workspaceId: world.a.workspace.id, title, ownerId: world.a.owner.id, parentPageId } });

describe("page writes", () => {
  it("deletePage notifies the page and every descendant that goes with it, and restorePage the ones it brings back", async () => {
    const parent = await newPage("parent");
    const child = await newPage("child", parent.id);
    const grandchild = await newPage("grandchild", child.id);
    const unrelated = await newPage("unrelated");

    await deletePage(prisma, parent.id, world.a.owner.id);
    expect([...pages].sort()).toEqual([parent.id, child.id, grandchild.id].sort());

    pages.length = 0;
    await restorePage(prisma, parent.id, world.a.owner.id);
    expect([...pages].sort()).toEqual([parent.id, child.id, grandchild.id].sort());
    expect(pages).not.toContain(unrelated.id);
  });

  it("a delete of a page that does not exist notifies nothing", async () => {
    expect(await deletePage(prisma, "no-such-page", world.a.owner.id)).toMatchObject({ error: "NOT_FOUND" });
    expect(pages).toEqual([]);
  });

  it("movePage notifies the moved page", async () => {
    const a = await newPage("a");
    const b = await newPage("b");
    await movePage(prisma, a.id, { parentPageId: b.id }, world.a.owner.id);
    expect(pages).toEqual([a.id]);
  });
});

describe("member writes", () => {
  it("transferring ownership notifies both users", async () => {
    await transferWorkspaceOwnership(prisma, world.a.workspace.id, world.a.owner.id, world.a.member.id);
    expect([...users].sort()).toEqual([world.a.owner.id, world.a.member.id].sort());
  });

  it("a refused transfer notifies nobody", async () => {
    await transferWorkspaceOwnership(prisma, world.a.workspace.id, world.a.member.id, world.a.owner.id);
    expect(users).toEqual([]);
  });

  it("assigning a role to a member notifies that user", async () => {
    const member = await prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId: world.a.workspace.id, userId: world.a.limited.id } });
    const adminRole = await prisma.workspaceRole.findUniqueOrThrow({
      where: { workspaceId_name: { workspaceId: world.a.workspace.id, name: "Admin" } },
    });
    await assignRoleToMember(prisma, member.id, adminRole.id, world.a.workspace.id, world.a.owner.id);
    expect(users).toEqual([world.a.limited.id]);
  });

  it("leaving a workspace notifies that user, and a refused leave notifies nobody", async () => {
    expect(await leaveWorkspace(prisma, world.a.workspace.id, world.a.member.id)).toEqual({ data: { ok: true } });
    expect(users).toEqual([world.a.member.id]);

    users.length = 0;
    expect(await leaveWorkspace(prisma, world.a.workspace.id, world.b.owner.id)).toMatchObject({ error: expect.any(String) });
    expect(users).toEqual([]);
  });
});

describe("app writes", () => {
  it("deleting an app with its pages notifies those pages, and an app that keeps its pages notifies none", async () => {
    const page = await newPage("in an app");
    const app = await prisma.app.create({
      data: {
        workspaceId: world.a.workspace.id,
        slug: "notify-app",
        name: "Notify",
        color: "#7C6FF7",
        createdById: world.a.owner.id,
        components: { create: [{ kind: "PAGE", primitiveId: page.id, label: "Page", createdByApp: true }] },
      },
    });
    const caller = { userId: world.a.owner.id, role: "OWNER" as const };

    await deleteApp(prisma, null, app.id, { cascadePrimitives: "none" }, caller);
    expect(pages).toEqual([]);

    await prisma.app.update({ where: { id: app.id }, data: { deletedAt: null } });
    await deleteApp(prisma, null, app.id, { cascadePrimitives: "all" }, caller);
    expect(pages).toEqual([page.id]);
  });
});

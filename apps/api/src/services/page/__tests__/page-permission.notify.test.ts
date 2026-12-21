/**
 * Spec 079, task 9: granting or revoking a page permission tells the page room
 * so every joined socket's access is re-checked at once. The notification goes
 * through a hook the socket layer installs (services never import the socket
 * plugin), and a failure of the hook never fails the grant or the revoke.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { grantPermission, revokePermission } from "../page-permission.service.js";
import { setAccessChangedHooks } from "../live/access-notify.js";

let world: TwoWorkspaceWorld;
let pageId = "";

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  pageId = (
    await prisma.page.create({ data: { workspaceId: world.a.workspace.id, title: "P", ownerId: world.a.owner.id } })
  ).id;
});

afterEach(() => {
  setAccessChangedHooks(null);
});

const input = () => ({
  pageId,
  subjectType: "user",
  subjectId: world.a.member.id,
  level: "edit",
  grantedById: world.a.owner.id,
});

describe("page permission changes notify the page room", () => {
  it("grantPermission and revokePermission each call the hook once with the page id, after the write", async () => {
    const calls: string[] = [];
    setAccessChangedHooks({ page: async (id) => {
      calls.push(id);
      // The write is already visible when the hook runs.
      const rows = await prisma.pagePermission.count({ where: { pageId: id } });
      calls.push(`rows:${rows}`);
    } });
    const granted = await grantPermission(prisma, input());
    if (!("data" in granted)) throw new Error("grant failed");
    await vi.waitFor(() => expect(calls).toEqual([pageId, "rows:1"]), { timeout: 10_000 });

    await revokePermission(prisma, granted.data.id);
    await vi.waitFor(() => expect(calls).toEqual([pageId, "rows:1", pageId, "rows:0"]), { timeout: 10_000 });
  });

  it("does not notify when nothing was written", async () => {
    const hook = vi.fn();
    setAccessChangedHooks({ page: hook });
    expect(await grantPermission(prisma, { ...input(), pageId: "no-such-page" })).toMatchObject({ error: "NOT_FOUND" });
    expect(await revokePermission(prisma, "no-such-permission")).toMatchObject({ error: "NOT_FOUND" });
    expect(hook).not.toHaveBeenCalled();
  });

  it("a hook that throws or rejects does not fail the grant or the revoke", async () => {
    setAccessChangedHooks({
      page: () => {
        throw new Error("room is down");
      },
    });
    const granted = await grantPermission(prisma, input());
    expect(granted).toHaveProperty("data");
    if (!("data" in granted)) return;

    setAccessChangedHooks({
      page: async () => {
        throw new Error("room is down, asynchronously");
      },
    });
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      expect(await revokePermission(prisma, granted.data.id)).toEqual({ data: { deleted: true } });
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
    expect(await prisma.pagePermission.count({ where: { pageId } })).toBe(0);
  });
});

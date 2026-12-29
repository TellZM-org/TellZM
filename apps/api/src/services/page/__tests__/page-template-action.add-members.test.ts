/**
 * The template `add_members` action and demo accounts.
 *
 * A demo user must never become a member of a real workspace (the expired-demo
 * prune once deleted every workspace a demo user belonged to), and nobody is
 * added to a demo sandbox.
 */
import { describe, it, expect } from "vitest";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { executeTemplateActions } from "../page-template-action.service.js";

const sfx = (): string => Math.random().toString(36).slice(2, 10);

async function seedUser(opts: { demo?: boolean } = {}): Promise<string> {
  const s = sfx();
  const user = await prisma.user.create({
    data: opts.demo
      ? { clerkId: `demo:${s}`, email: `demo-${s}@demo.tellzm.com`, isDemoUser: true }
      : { clerkId: `user_${s}`, email: `user-${s}@example.com` },
  });
  return user.id;
}

async function seedWorkspace(ownerId: string, opts: { sandbox?: boolean } = {}): Promise<string> {
  const s = sfx();
  const company = await prisma.company.create({ data: { name: `Co ${s}`, slug: `co-${s}` } });
  const workspace = await prisma.workspace.create({
    data: {
      name: `WS ${s}`,
      slug: `ws-${s}`,
      companyId: company.id,
      isDemoSandbox: opts.sandbox === true,
      members: { create: { userId: ownerId, role: "OWNER" } },
    },
  });
  const role = await prisma.workspaceRole.create({
    data: { workspaceId: workspace.id, name: "Owner", isBuiltIn: true, capabilities: BUILT_IN_ROLE_DEFAULTS.OWNER.capabilities },
  });
  await prisma.workspaceMember.updateMany({ where: { workspaceId: workspace.id }, data: { roleId: role.id } });
  return workspace.id;
}

function addMembers(userIds: string[]) {
  return [{ type: "add_members", config: { userIds }, order: 0 }];
}

describe("executeTemplateActions — add_members and demo accounts", () => {
  it("refuses to add a demo user to a workspace that is not a demo sandbox, and adds no one", async () => {
    const ownerId = await seedUser();
    const workspaceId = await seedWorkspace(ownerId);
    const demoId = await seedUser({ demo: true });
    const realId = await seedUser();

    const [result] = await executeTemplateActions(
      prisma,
      addMembers([realId, demoId]),
      {},
      ownerId,
      workspaceId,
    );

    expect(result?.status).toBe("error");
    expect(await prisma.workspaceMember.count({ where: { workspaceId, userId: { in: [realId, demoId] } } })).toBe(0);
  });

  it("refuses to add anyone to a demo sandbox", async () => {
    const demoOwnerId = await seedUser({ demo: true });
    const workspaceId = await seedWorkspace(demoOwnerId, { sandbox: true });
    const realId = await seedUser();
    const otherDemoId = await seedUser({ demo: true });

    const [result] = await executeTemplateActions(
      prisma,
      addMembers([realId, otherDemoId]),
      {},
      demoOwnerId,
      workspaceId,
    );

    expect(result?.status).toBe("error");
    expect(
      await prisma.workspaceMember.count({ where: { workspaceId, userId: { in: [realId, otherDemoId] } } }),
    ).toBe(0);
  });

  it("still adds colleagues to an ordinary workspace", async () => {
    const ownerId = await seedUser();
    const workspaceId = await seedWorkspace(ownerId);
    const realId = await seedUser();
    const { companyId } = await prisma.workspace.findUniqueOrThrow({ where: { id: workspaceId } });
    await prisma.companyMember.create({ data: { companyId, userId: realId } });

    const [result] = await executeTemplateActions(prisma, addMembers([realId]), {}, ownerId, workspaceId);

    expect(result).toMatchObject({ status: "ok", output: { addedCount: 1 } });
    expect(await prisma.workspaceMember.count({ where: { workspaceId, userId: realId, isActive: true } })).toBe(1);
  });
});

import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma, resetDb } from "../../__tests__/setup.js";
import { resetEditionForTests } from "../../edition/registry.js";
import { acceptInviteWithPassword, hashInviteToken } from "../invite.service.js";
import { inviteMember } from "../company-member.service.js";
import { insertCompany } from "../company-insert.service.js";
import { createWorkspace, inviteWorkspaceMember } from "../workspace.service.js";

const person = () => {
  const id = randomUUID().slice(0, 8);
  return prisma.user.create({
    data: { clerkId: `local_${id}`, email: `p-${id}@example.test`, name: "Owner" },
  });
};

async function installation() {
  const owner = await person();
  const created = await prisma.$transaction((tx) =>
    insertCompany(tx, { name: "Acme", slug: `acme-${randomUUID().slice(0, 8)}` }, owner.id),
  );
  if ("error" in created) throw new Error(created.error);
  const workspace = await createWorkspace(prisma, owner.id, {
    name: "Team",
    slug: `team-${randomUUID().slice(0, 8)}`,
  });
  if ("error" in workspace) throw new Error(workspace.error);
  return { owner, companyId: created.data.id, workspaceId: workspace.data.id };
}

beforeEach(async () => {
  await resetDb();
  resetEditionForTests();
});

describe("acceptInviteWithPassword and company invitations", () => {
  it("joins as MEMBER and closes a pending company ADMIN invite", async () => {
    const { owner, companyId, workspaceId } = await installation();
    const email = "both@example.test";
    await inviteMember(prisma, companyId, { email, role: "ADMIN" }, owner.id);
    const wsInvite = await inviteWorkspaceMember(prisma, workspaceId, { email, role: "MEMBER" }, owner.id);
    if (!("data" in wsInvite)) throw new Error(wsInvite.error);

    const result = await acceptInviteWithPassword(prisma, null, {
      token: wsInvite.data.token,
      name: "Joiner",
      password: "correct horse battery staple",
      sessionCookie: null,
      ipAddress: "198.51.100.1",
      userAgent: "vitest",
    });
    expect(result).toMatchObject({ ok: true });

    const row = await prisma.companyMember.findFirstOrThrow({
      where: { companyId, user: { email } },
    });
    expect(row.role).toBe("MEMBER");
    expect(row.inviteTokenHash).toBeNull();
    expect(row.isActive).toBe(true);
  });

  it("invalidates the company invitation token after password accept", async () => {
    const { owner, companyId, workspaceId } = await installation();
    const email = "token@example.test";
    const companyInvite = await inviteMember(prisma, companyId, { email, role: "ADMIN" }, owner.id);
    if (!("data" in companyInvite) || !companyInvite.data.token) throw new Error("company invite failed");
    const companyToken = companyInvite.data.token;
    const wsInvite = await inviteWorkspaceMember(prisma, workspaceId, { email, role: "MEMBER" }, owner.id);
    if (!("data" in wsInvite)) throw new Error(wsInvite.error);

    await acceptInviteWithPassword(prisma, null, {
      token: wsInvite.data.token,
      name: "Joiner",
      password: "correct horse battery staple",
      sessionCookie: null,
      ipAddress: "198.51.100.2",
      userAgent: null,
    });

    const cm = await prisma.companyMember.findFirstOrThrow({ where: { companyId, user: { email } } });
    expect(cm.inviteTokenHash).not.toBe(hashInviteToken(companyToken));
  });
});

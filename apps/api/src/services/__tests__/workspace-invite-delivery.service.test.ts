import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, resetDb } from "../../__tests__/setup.js";
import { resetEditionForTests } from "../../edition/registry.js";
import { insertCompany } from "../company-insert.service.js";
import { createWorkspace } from "../workspace.service.js";
import {
  assertWorkspaceInviteDeliverable,
  resolveWorkspaceInviteUrlForResponse,
} from "../workspace-invite-delivery.service.js";
import { INVITE_NEEDS_ADMIN } from "@axon/shared-types";

vi.mock("../mail/transport.js", () => ({
  isMailAvailable: vi.fn(() => false),
}));

import { isMailAvailable } from "../mail/transport.js";

const person = () => {
  const id = randomUUID().slice(0, 8);
  return prisma.user.create({
    data: { clerkId: `local_${id}`, email: `p-${id}@example.test`, name: "Person" },
  });
};

async function seed() {
  const owner = await person();
  const created = await prisma.$transaction((tx) =>
    insertCompany(tx, { name: "Acme", slug: `acme-${randomUUID().slice(0, 8)}` }, owner.id),
  );
  if ("error" in created) throw new Error(created.error);
  const workspace = await createWorkspace(prisma, owner.id, {
    name: "Ws",
    slug: `ws-${randomUUID().slice(0, 8)}`,
  });
  if ("error" in workspace) throw new Error(workspace.error);
  return { owner, workspaceId: workspace.data.id, companyId: created.data.id };
}

beforeEach(async () => {
  await resetDb();
  resetEditionForTests();
  vi.mocked(isMailAvailable).mockReturnValue(false);
});

describe("assertWorkspaceInviteDeliverable", () => {
  it("refuses a placeholder invite when the inviter is not a company admin and mail is off", async () => {
    const { workspaceId, companyId } = await seed();
    const member = await person();
    await prisma.companyMember.create({
      data: { companyId, userId: member.id, role: "MEMBER", isActive: true },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId, userId: member.id, role: "ADMIN", isActive: true },
    });

    const refusal = await assertWorkspaceInviteDeliverable(prisma, {
      workspaceId,
      inviterUserId: member.id,
      invitee: null,
    });
    expect(refusal).toEqual({
      error: INVITE_NEEDS_ADMIN,
      message: expect.stringContaining("administrator"),
    });
  });

  it("allows company admins and existing accounts", async () => {
    const { owner, workspaceId } = await seed();
    const existing = await prisma.user.create({
      data: { clerkId: "local_exist", email: "exist@example.test", name: "Exist" },
    });
    expect(
      await assertWorkspaceInviteDeliverable(prisma, {
        workspaceId,
        inviterUserId: owner.id,
        invitee: null,
      }),
    ).toBeNull();
    expect(
      await assertWorkspaceInviteDeliverable(prisma, {
        workspaceId,
        inviterUserId: owner.id,
        invitee: { clerkId: existing.clerkId },
      }),
    ).toBeNull();
  });
});

describe("resolveWorkspaceInviteUrlForResponse", () => {
  it("hides the link from workspace-only admins inviting placeholders", async () => {
    const { workspaceId, companyId } = await seed();
    const member = await person();
    await prisma.companyMember.create({
      data: { companyId, userId: member.id, role: "MEMBER", isActive: true },
    });
    const placeholder = await prisma.user.create({
      data: { clerkId: "placeholder_x", email: "new@example.test", name: null },
    });

    vi.stubEnv("APP_URL", "https://app.example.test");
    const hidden = await resolveWorkspaceInviteUrlForResponse(prisma, {
      workspaceId,
      inviterUserId: member.id,
      inviteeUserId: placeholder.id,
      token: "a".repeat(43),
    });
    expect(hidden).toBeUndefined();
    vi.unstubAllEnvs();
  });
});

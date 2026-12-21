/**
 * Owner leaves, account closure (spec 080, T103). Release gate: closing the account of a user who owns a
 * workflow succeeds, with no foreign-key failure on `Workflow.ownerId` (Restrict since migration B), and the
 * workflow survives with a new owner. The identity provider is mocked, as in account-closure.test.ts.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../../__tests__/auth-test-port.js";
import type { MemberRole } from "@prisma/client";


vi.hoisted(() => {
  process.env["CLERK_SECRET_KEY"] ??= "sk_test_account_closure_owner_left";
});

import { prisma } from "../../../__tests__/setup.js";
import { closeAccount } from "../account-closure.service.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

async function makeUser(name: string) {
  return prisma.user.create({
    data: { clerkId: `clerk_${sfx()}`, email: `${sfx()}@example.com`, name },
  });
}

async function makeWorkspace(): Promise<string> {
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${sfx()}` } });
  const workspace = await prisma.workspace.create({
    data: { name: "Team", slug: `team-${sfx()}`, companyId: company.id },
  });
  return workspace.id;
}

async function addMember(workspaceId: string, userId: string, role: MemberRole, joinedAt?: Date): Promise<void> {
  await prisma.workspaceMember.create({
    data: { workspaceId, userId, role, isActive: true, ...(joinedAt ? { joinedAt } : {}) },
  });
}

/** A workflow owned by `ownerId` with one running rule. */
async function makeWorkflow(workspaceId: string, ownerId: string): Promise<{ id: string; rule: string }> {
  const workflow = await prisma.workflow.create({
    data: { workspaceId, name: "Owned flow", createdById: ownerId, ownerId },
  });
  const rule = await prisma.workflowRule.create({
    data: {
      workflowId: workflow.id,
      trigger: { type: "task.created", config: {} },
      triggerType: "task.created",
      conditions: { match: "all", items: [] },
      schemaVersion: 2,
    },
  });
  return { id: workflow.id, rule: rule.id };
}

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

  // The real dispatcher runs here and delivers only on channels that exist as rows; the test database has none.
  await prisma.communicationChannel.upsert({
    where: { key: "in_app" },
    create: { key: "in_app", name: "In-app", isEnabled: true },
    update: { isEnabled: true },
  });
});

describe("T103: closing an account that owns a workflow", () => {
  it("succeeds, and the workflow survives with the workspace owner as its new owner", async () => {
    const workspaceId = await makeWorkspace();
    const owner = await makeUser("Owner");
    const closing = await makeUser("Closing admin");
    await addMember(workspaceId, owner.id, "OWNER");
    await addMember(workspaceId, closing.id, "ADMIN");
    const wf = await makeWorkflow(workspaceId, closing.id);

    const result = await closeAccount(prisma, closing.id, { confirmEmail: closing.email });

    expect("data" in result && result.data.anonymised).toBe(true);
    // The user row is anonymised, never deleted, so the Restrict foreign key is never reached.
    expect(await prisma.user.findUnique({ where: { id: closing.id } })).not.toBeNull();
    expect((await prisma.workflow.findUnique({ where: { id: wf.id } }))?.ownerId).toBe(owner.id);
    expect((await prisma.workflowRule.findUnique({ where: { id: wf.rule } }))?.pausedReason).toBe("owner_left");

    // Checked as the rows the real dispatcher writes.
    const notified = (
      await prisma.notification.findMany({ where: { type: "workflow.owner_left" }, select: { userId: true } })
    )
      .map((row) => row.userId)
      .sort();
    expect(notified).toEqual([owner.id]);
  });

  it("when the closing user is the sole workspace owner, the workflow goes to the successor promoted in the same closure", async () => {
    const workspaceId = await makeWorkspace();
    const closing = await makeUser("Sole owner");
    const successor = await makeUser("Longest-standing admin");
    const member = await makeUser("Member");
    await addMember(workspaceId, closing.id, "OWNER");
    await addMember(workspaceId, successor.id, "ADMIN", new Date("2021-01-01"));
    await addMember(workspaceId, member.id, "MEMBER", new Date("2020-01-01"));
    const wf = await makeWorkflow(workspaceId, closing.id);

    const result = await closeAccount(prisma, closing.id, { confirmEmail: closing.email });

    expect("data" in result && result.data.anonymised).toBe(true);
    const promoted = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId, userId: successor.id } },
    });
    expect(promoted?.role).toBe("OWNER");
    expect((await prisma.workflow.findUnique({ where: { id: wf.id } }))?.ownerId).toBe(successor.id);
  });
});

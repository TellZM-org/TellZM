/**
 * Owner leaves, user archival (spec 080, T103): archiving a user who owns a workflow pauses its rules with
 * owner_left, hands the workflow to the workspace owner in the archival transaction, and notifies the admins
 * once per workflow after it commits. The user row is archived, never deleted.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { MemberRole } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { archiveUser } from "../user-archival.service.js";
import { isServiceError } from "../../../lib/service-result.js";
import type { ArchivalAuditActor } from "@axon/shared-types";

const ACTOR: ArchivalAuditActor = { id: "test-actor", email: "actor@example.com", name: "Actor" };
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

async function addMember(workspaceId: string, userId: string, role: MemberRole): Promise<void> {
  await prisma.workspaceMember.create({ data: { workspaceId, userId, role, isActive: true } });
}

async function makeWorkflow(
  workspaceId: string,
  ownerId: string,
  pausedReason: string | null,
): Promise<{ id: string; rule: string }> {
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
      pausedReason,
    },
  });
  return { id: workflow.id, rule: rule.id };
}

beforeEach(async () => {
  // The real dispatcher runs here and delivers only on channels that exist as rows; the test database has none.
  await prisma.communicationChannel.upsert({
    where: { key: "in_app" },
    create: { key: "in_app", name: "In-app", isEnabled: true },
    update: { isEnabled: true },
  });
});

describe("T103: archiving a user who owns a workflow", () => {
  it("hands the workflow to the workspace owner, pauses the rules and notifies the owner and admins once", async () => {
    const workspaceId = await makeWorkspace();
    const owner = await makeUser("Owner");
    const admin = await makeUser("Admin");
    const archived = await makeUser("Archived");
    await addMember(workspaceId, owner.id, "OWNER");
    await addMember(workspaceId, admin.id, "ADMIN");
    await addMember(workspaceId, archived.id, "MEMBER");
    const wf = await makeWorkflow(workspaceId, archived.id, null);

    const result = await archiveUser(prisma, archived.id, { reassignments: [] }, ACTOR);

    expect(isServiceError(result)).toBe(false);
    const row = await prisma.user.findUnique({ where: { id: archived.id } });
    expect(row).not.toBeNull();
    expect(row?.deletedAt).not.toBeNull();
    expect((await prisma.workflow.findUnique({ where: { id: wf.id } }))?.ownerId).toBe(owner.id);
    expect((await prisma.workflowRule.findUnique({ where: { id: wf.rule } }))?.pausedReason).toBe("owner_left");

    // Checked as the rows the real dispatcher writes.
    const notified = (
      await prisma.notification.findMany({ where: { type: "workflow.owner_left" }, select: { userId: true } })
    )
      .map((row) => row.userId)
      .sort();
    expect(notified).toEqual([admin.id, owner.id].sort());
  });

  it("keeps a rule's existing pause reason", async () => {
    const workspaceId = await makeWorkspace();
    const owner = await makeUser("Owner");
    const archived = await makeUser("Archived");
    await addMember(workspaceId, owner.id, "OWNER");
    await addMember(workspaceId, archived.id, "MEMBER");
    const wf = await makeWorkflow(workspaceId, archived.id, "failures");

    await archiveUser(prisma, archived.id, { reassignments: [] }, ACTOR);

    expect((await prisma.workflowRule.findUnique({ where: { id: wf.rule } }))?.pausedReason).toBe("failures");
  });
});

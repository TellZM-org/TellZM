/**
 * Owner leaves, workspace paths (spec 080, T103): a member leaving the workspace (leaveWorkspace) and an
 * admin deactivating a member (deactivateWorkspaceMember, which the members route calls). Each pauses the
 * member's rules with owner_left, hands their workflows to the workspace owner, and notifies the admins
 * once per workflow. Runs against the test database; the notification dispatch is replaced so it can be counted.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { MemberRole } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import { deactivateWorkspaceMember, leaveWorkspace, removeWorkspaceMember } from "../workspace.service.js";
import { notifyOwnerLeft } from "../workflow/owner-left.service.js";

const { dispatch } = vi.hoisted(() => ({
  dispatch: vi.fn(async (_prisma: unknown, _args: unknown): Promise<void> => undefined),
}));

vi.mock("../notification-dispatcher.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../notification-dispatcher.service.js")>();
  return { ...actual, dispatchNotification: dispatch };
});

const sfx = (): string => Math.random().toString(36).slice(2, 9);

async function makeUser(name: string): Promise<string> {
  const user = await prisma.user.create({
    data: { clerkId: `clerk_${sfx()}`, email: `${sfx()}@example.com`, name },
  });
  return user.id;
}

async function makeWorkspace(): Promise<string> {
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${sfx()}` } });
  const workspace = await prisma.workspace.create({
    data: { name: "Team", slug: `team-${sfx()}`, companyId: company.id },
  });
  return workspace.id;
}

async function addMember(workspaceId: string, userId: string, role: MemberRole): Promise<string> {
  const row = await prisma.workspaceMember.create({ data: { workspaceId, userId, role, isActive: true } });
  return row.id;
}

/** A workflow owned by `ownerId`: one running rule and one rule the plan paused. */
async function makeWorkflowWithRules(workspaceId: string, ownerId: string): Promise<{ id: string; running: string; planned: string }> {
  const workflow = await prisma.workflow.create({
    data: { workspaceId, name: "Owned flow", createdById: ownerId, ownerId },
  });
  const base = {
    workflowId: workflow.id,
    trigger: { type: "task.created", config: {} },
    triggerType: "task.created",
    conditions: { match: "all", items: [] },
    schemaVersion: 2,
  };
  const running = await prisma.workflowRule.create({ data: { ...base, pausedReason: null } });
  const planned = await prisma.workflowRule.create({ data: { ...base, pausedReason: "plan" } });
  return { id: workflow.id, running: running.id, planned: planned.id };
}

function ownerLeftCalls(): { userId: string }[] {
  return dispatch.mock.calls
    .map((call) => call[1] as { typeKey?: string; userId?: string })
    .filter((args) => args.typeKey === "workflow.owner_left")
    .map((args) => ({ userId: args.userId ?? "" }));
}

describe("T103: owner leaves a workspace", () => {
  beforeEach(() => {
    dispatch.mockClear();
  });

  it("leaveWorkspace pauses the leaver's rules, hands the workflow to the owner and notifies the admins once", async () => {
    const workspaceId = await makeWorkspace();
    const owner = await makeUser("Owner");
    const admin = await makeUser("Admin");
    const leaver = await makeUser("Leaver");
    await addMember(workspaceId, owner, "OWNER");
    await addMember(workspaceId, admin, "ADMIN");
    await addMember(workspaceId, leaver, "MEMBER");
    const wf = await makeWorkflowWithRules(workspaceId, leaver);

    const result = await leaveWorkspace(prisma, workspaceId, leaver);

    expect("data" in result && result.data.ok).toBe(true);
    expect((await prisma.workflow.findUnique({ where: { id: wf.id } }))?.ownerId).toBe(owner);
    expect((await prisma.workflowRule.findUnique({ where: { id: wf.running } }))?.pausedReason).toBe("owner_left");
    // A rule already paused for the plan keeps that reason.
    expect((await prisma.workflowRule.findUnique({ where: { id: wf.planned } }))?.pausedReason).toBe("plan");

    const sent = ownerLeftCalls().map((call) => call.userId).sort();
    expect(sent).toEqual([admin, owner].sort());
  });

  it("deactivateWorkspaceMember does the same for an admin's removal of a member", async () => {
    const workspaceId = await makeWorkspace();
    const owner = await makeUser("Owner");
    const admin = await makeUser("Admin");
    const removed = await makeUser("Removed");
    await addMember(workspaceId, owner, "OWNER");
    await addMember(workspaceId, admin, "ADMIN");
    const removedMemberId = await addMember(workspaceId, removed, "MEMBER");
    const wf = await makeWorkflowWithRules(workspaceId, removed);

    const notices = await deactivateWorkspaceMember(prisma, { workspaceId, memberId: removedMemberId, userId: removed });

    const member = await prisma.workspaceMember.findUnique({ where: { id: removedMemberId } });
    expect(member?.isActive).toBe(false);
    expect((await prisma.workflow.findUnique({ where: { id: wf.id } }))?.ownerId).toBe(owner);
    expect((await prisma.workflowRule.findUnique({ where: { id: wf.running } }))?.pausedReason).toBe("owner_left");
    expect((await prisma.workflowRule.findUnique({ where: { id: wf.planned } }))?.pausedReason).toBe("plan");
    expect(notices).toHaveLength(1);
    expect(notices[0]?.reason).toBe("deactivated");
    expect(notices[0]?.recipientIds.sort()).toEqual([admin, owner].sort());
  });

  it("removeWorkspaceMember (DELETE route) deletes the row, hands the workflow to the owner and notifies the admins once", async () => {
    const workspaceId = await makeWorkspace();
    const owner = await makeUser("Owner");
    const admin = await makeUser("Admin");
    const removed = await makeUser("Removed");
    await addMember(workspaceId, owner, "OWNER");
    await addMember(workspaceId, admin, "ADMIN");
    const removedMemberId = await addMember(workspaceId, removed, "MEMBER");
    const wf = await makeWorkflowWithRules(workspaceId, removed);

    const notices = await removeWorkspaceMember(prisma, { workspaceId, memberId: removedMemberId, userId: removed });
    // The route sends the notices after the transaction, as it does here.
    await notifyOwnerLeft(prisma, notices);

    expect(await prisma.workspaceMember.findUnique({ where: { id: removedMemberId } })).toBeNull();
    expect((await prisma.workflow.findUnique({ where: { id: wf.id } }))?.ownerId).toBe(owner);
    expect((await prisma.workflowRule.findUnique({ where: { id: wf.running } }))?.pausedReason).toBe("owner_left");
    expect((await prisma.workflowRule.findUnique({ where: { id: wf.planned } }))?.pausedReason).toBe("plan");
    expect(ownerLeftCalls().map((call) => call.userId).sort()).toEqual([admin, owner].sort());
  });
});

/**
 * Owner leaves (spec 080, T103, R6): handleOwnerLeft pauses the leaving person's rules and hands their
 * workflows to the workspace owner (or the oldest admin when the leaver is the owner); notifyOwnerLeft
 * sends one notice per admin per workflow. Runs against the test database; the notification dispatch is
 * replaced so its calls can be counted.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { MemberRole } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { handleOwnerLeft, notifyOwnerLeft } from "../owner-left.service.js";

const { dispatch } = vi.hoisted(() => ({
  // Mirrors dispatchNotification(prisma, args): the args are read by the tests.
  dispatch: vi.fn(async (_prisma: unknown, _args: unknown): Promise<void> => undefined),
}));

vi.mock("../../notification-dispatcher.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../notification-dispatcher.service.js")>();
  return { ...actual, dispatchNotification: dispatch };
});

const sfx = (): string => Math.random().toString(36).slice(2, 9);

async function makeUser(name: string): Promise<string> {
  const user = await prisma.user.create({
    data: { clerkId: `clerk_${sfx()}`, email: `${sfx()}@example.com`, name },
  });
  return user.id;
}

async function makeWorkspace(): Promise<{ id: string; slug: string }> {
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${sfx()}` } });
  const workspace = await prisma.workspace.create({
    data: { name: "Team", slug: `team-${sfx()}`, companyId: company.id },
    select: { id: true, slug: true },
  });
  return workspace;
}

async function addMember(
  workspaceId: string,
  userId: string,
  role: MemberRole,
  opts: { joinedAt?: Date; isActive?: boolean } = {},
): Promise<void> {
  await prisma.workspaceMember.create({
    data: {
      workspaceId,
      userId,
      role,
      isActive: opts.isActive ?? true,
      ...(opts.joinedAt ? { joinedAt: opts.joinedAt } : {}),
    },
  });
}

/** A workflow owned by `ownerId`, with one rule per entry of `pauses` (null = running). */
async function makeWorkflow(
  workspaceId: string,
  ownerId: string,
  name: string,
  pauses: (string | null)[] = [null],
): Promise<{ id: string; rules: string[] }> {
  const workflow = await prisma.workflow.create({
    data: { workspaceId, name, createdById: ownerId, ownerId },
  });
  const rules: string[] = [];
  for (const pausedReason of pauses) {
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
    rules.push(rule.id);
  }
  return { id: workflow.id, rules };
}

/** Runs handleOwnerLeft in its own transaction, as the four callers do. */
function leave(input: Parameters<typeof handleOwnerLeft>[1]) {
  return prisma.$transaction((tx) => handleOwnerLeft(tx, input));
}

function calls(typeKey: string): { userId: string; data: Record<string, unknown> }[] {
  return dispatch.mock.calls
    .map((call) => call[1] as { typeKey?: string; userId?: string; data?: Record<string, unknown> })
    .filter((args) => args.typeKey === typeKey)
    .map((args) => ({ userId: args.userId ?? "", data: args.data ?? {} }));
}

describe("T103: handleOwnerLeft", () => {
  beforeEach(() => {
    dispatch.mockClear();
  });

  it("pauses the running rules with owner_left and keeps a rule's existing pause reason", async () => {
    const ws = await makeWorkspace();
    const owner = await makeUser("Owner");
    const leaver = await makeUser("Leaver");
    await addMember(ws.id, owner, "OWNER");
    await addMember(ws.id, leaver, "MEMBER");
    const wf = await makeWorkflow(ws.id, leaver, "Invoices", [null, "plan"]);

    await leave({ workspaceId: ws.id, userId: leaver, reason: "left" });

    const rules = await prisma.workflowRule.findMany({ where: { workflowId: wf.id }, orderBy: { id: "asc" } });
    const reasons = rules.map((rule) => rule.pausedReason).sort();
    expect(reasons).toEqual(["owner_left", "plan"]);
    const planRule = rules.find((rule) => rule.pausedReason === "plan");
    expect(planRule?.id).toBe(wf.rules[1]);
  });

  it("hands the workflow to the workspace owner", async () => {
    const ws = await makeWorkspace();
    const owner = await makeUser("Owner");
    const leaver = await makeUser("Leaver");
    await addMember(ws.id, owner, "OWNER");
    await addMember(ws.id, leaver, "ADMIN");
    const wf = await makeWorkflow(ws.id, leaver, "Invoices");

    const notices = await leave({ workspaceId: ws.id, userId: leaver, reason: "deactivated" });

    const row = await prisma.workflow.findUnique({ where: { id: wf.id } });
    expect(row?.ownerId).toBe(owner);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.newOwnerId).toBe(owner);
    expect(notices[0]?.reason).toBe("deactivated");
  });

  it("when the leaver is the workspace owner, hands over to the oldest active admin", async () => {
    const ws = await makeWorkspace();
    const leaver = await makeUser("Owner who leaves");
    const retired = await makeUser("Retired admin");
    const first = await makeUser("First admin");
    const second = await makeUser("Second admin");
    await addMember(ws.id, leaver, "OWNER");
    await addMember(ws.id, retired, "ADMIN", { joinedAt: new Date("2020-01-01"), isActive: false });
    await addMember(ws.id, second, "ADMIN", { joinedAt: new Date("2024-06-01") });
    await addMember(ws.id, first, "ADMIN", { joinedAt: new Date("2023-01-01") });
    const wf = await makeWorkflow(ws.id, leaver, "Reports");

    await leave({ workspaceId: ws.id, userId: leaver, reason: "left" });

    const row = await prisma.workflow.findUnique({ where: { id: wf.id } });
    expect(row?.ownerId).toBe(first);
  });

  it("with no one to hand to, keeps the owner and still pauses the rules", async () => {
    const ws = await makeWorkspace();
    const leaver = await makeUser("Lone owner");
    await addMember(ws.id, leaver, "OWNER");
    const wf = await makeWorkflow(ws.id, leaver, "Orphan");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const notices = await leave({ workspaceId: ws.id, userId: leaver, reason: "closed" });

    const row = await prisma.workflow.findUnique({ where: { id: wf.id } });
    expect(row?.ownerId).toBe(leaver);
    expect(notices[0]?.newOwnerId).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    const rule = await prisma.workflowRule.findUnique({ where: { id: wf.rules[0] } });
    expect(rule?.pausedReason).toBe("owner_left");
  });

  it("without a workspace id, covers every workspace the person owns a workflow in", async () => {
    const wsA = await makeWorkspace();
    const wsB = await makeWorkspace();
    const ownerA = await makeUser("Owner A");
    const ownerB = await makeUser("Owner B");
    const leaver = await makeUser("Leaver");
    await addMember(wsA.id, ownerA, "OWNER");
    await addMember(wsA.id, leaver, "MEMBER");
    await addMember(wsB.id, ownerB, "OWNER");
    await addMember(wsB.id, leaver, "MEMBER");
    const inA = await makeWorkflow(wsA.id, leaver, "A flow");
    const inB = await makeWorkflow(wsB.id, leaver, "B flow");

    const notices = await leave({ userId: leaver, reason: "archived" });

    expect(notices).toHaveLength(2);
    expect((await prisma.workflow.findUnique({ where: { id: inA.id } }))?.ownerId).toBe(ownerA);
    expect((await prisma.workflow.findUnique({ where: { id: inB.id } }))?.ownerId).toBe(ownerB);
  });

  it("leaves other people's workflows and rules alone", async () => {
    const ws = await makeWorkspace();
    const owner = await makeUser("Owner");
    const leaver = await makeUser("Leaver");
    await addMember(ws.id, owner, "OWNER");
    await addMember(ws.id, leaver, "MEMBER");
    const mine = await makeWorkflow(ws.id, leaver, "Mine");
    const theirs = await makeWorkflow(ws.id, owner, "Theirs");

    await leave({ workspaceId: ws.id, userId: leaver, reason: "left" });

    expect((await prisma.workflow.findUnique({ where: { id: theirs.id } }))?.ownerId).toBe(owner);
    expect((await prisma.workflowRule.findUnique({ where: { id: theirs.rules[0] } }))?.pausedReason).toBeNull();
    expect((await prisma.workflow.findUnique({ where: { id: mine.id } }))?.ownerId).toBe(owner);
  });

  it("returns nothing when the person owns no workflow", async () => {
    const ws = await makeWorkspace();
    const member = await makeUser("Member");
    await addMember(ws.id, member, "MEMBER");

    const notices = await leave({ workspaceId: ws.id, userId: member, reason: "left" });

    expect(notices).toEqual([]);
  });

  it("notifyOwnerLeft sends one notice per admin per workflow, with the workflow's link", async () => {
    const ws = await makeWorkspace();
    const owner = await makeUser("Owner");
    const admin = await makeUser("Admin");
    const leaver = await makeUser("Leaver");
    await addMember(ws.id, owner, "OWNER");
    await addMember(ws.id, admin, "ADMIN");
    await addMember(ws.id, leaver, "ADMIN");
    const first = await makeWorkflow(ws.id, leaver, "First");
    await makeWorkflow(ws.id, leaver, "Second");

    const notices = await leave({ workspaceId: ws.id, userId: leaver, reason: "left" });
    await notifyOwnerLeft(prisma, notices);

    const sent = calls("workflow.owner_left");
    // Two workflows, two recipients (owner and admin): four notices, none to the leaver.
    expect(sent).toHaveLength(4);
    expect(sent.filter((s) => s.userId === admin)).toHaveLength(2);
    expect(sent.filter((s) => s.userId === owner)).toHaveLength(2);
    expect(sent.some((s) => s.userId === leaver)).toBe(false);

    const appBase = (process.env["APP_URL"] ?? "http://localhost:3000").replace(/\/+$/, "");
    const link = sent.find((s) => s.data["workflowId"] === first.id)?.data["url"];
    expect(link).toBe(`${appBase}/${ws.slug}/workflows/${first.id}`);
  });
});

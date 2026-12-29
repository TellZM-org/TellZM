/**
 * The daily job that ends invitations which ran out. One that cannot be ended must not keep the others, and the seats
 * of those who went are free whatever happens.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, resetDb } from "../../__tests__/setup.js";
import { runInviteExpirySweep } from "../invite-expiry.worker.js";

const scheduleSeatSync = vi.hoisted(() => vi.fn());
vi.mock("../../edition/entitlements.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../edition/entitlements.js")>()),
  scheduleSeatSync,
}));

const YESTERDAY = new Date(Date.now() - 24 * 60 * 60 * 1000);
let companyId: string;
let workspaceId: string;
let ownerId: string;

async function invited(name: string): Promise<string> {
  const user = await prisma.user.create({ data: { clerkId: `placeholder_${name}@sweep.test`, email: `${name}@sweep.test` } });
  await prisma.workspaceMember.create({
    data: { workspaceId, userId: user.id, invitedAt: YESTERDAY, inviteTokenHash: `hash-${name}`, inviteExpiresAt: YESTERDAY },
  });
  return user.id;
}

beforeEach(async () => {
  await resetDb();
  scheduleSeatSync.mockReset().mockResolvedValue(undefined);
  const owner = await prisma.user.create({ data: { clerkId: "c_owner", email: "owner@sweep.test" } });
  ownerId = owner.id;
  companyId = (await prisma.company.create({ data: { name: "Sweep", slug: "sweep" } })).id;
  workspaceId = (await prisma.workspace.create({ data: { name: "Sweep", slug: "sweep-ws", companyId } })).id;
  await prisma.workspaceMember.create({ data: { workspaceId, userId: owner.id, role: "OWNER" } });
});

describe("the daily job for invitations that ran out", () => {
  it("the first of three is in a team: all three go, and the seats are counted again", async () => {
    const people = [await invited("ann"), await invited("ben"), await invited("cem")];
    await prisma.team.create({ data: { workspaceId, name: "Design", members: { create: { userId: people[0]! } } } });

    expect(await runInviteExpirySweep()).toEqual({ workspaceInvites: 3, companyInvites: 0, placeholderUsers: 3, companiesSynced: 1 });

    expect(await prisma.user.count({ where: { id: { in: people } } })).toBe(0);
    expect(await prisma.teamMember.count()).toBe(0);
    expect(scheduleSeatSync).toHaveBeenCalledWith(companyId);
  });

  it("somebody who is named in a routine stays as a name, the others go", async () => {
    const [ann, ben] = [await invited("ann"), await invited("ben")];
    await prisma.routine.create({
      data: { workspaceId, name: "Weekly", creatorId: ownerId, startDate: new Date(), frequency: "WEEKLY", participants: { create: { userId: ann } } },
    });

    expect(await runInviteExpirySweep()).toMatchObject({ workspaceInvites: 2, placeholderUsers: 1, companiesSynced: 1 });

    expect(await prisma.user.findMany({ where: { id: { in: [ann, ben] } }, select: { id: true } })).toEqual([{ id: ann }]);
    expect(await prisma.workspaceMember.count({ where: { workspaceId } })).toBe(1);
  });

  it("a placeholder that an earlier run left behind goes too; people with an account and open invitations stay", async () => {
    await prisma.user.create({ data: { clerkId: "placeholder_left@sweep.test", email: "left@sweep.test" } });
    const account = await prisma.user.create({ data: { clerkId: "c_dora", email: "dora@sweep.test" } });
    const waiting = await invited("eva");
    await prisma.workspaceMember.updateMany({ where: { userId: waiting }, data: { inviteExpiresAt: new Date(Date.now() + 1e8) } });

    expect(await runInviteExpirySweep()).toMatchObject({ workspaceInvites: 0, placeholderUsers: 1 });

    expect(await prisma.user.count({ where: { id: { in: [account.id, waiting] } } })).toBe(2);
  });
});

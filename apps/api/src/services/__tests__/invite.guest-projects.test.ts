/**
 * Spec 086 US4: an invitation names the projects a guest will see. Every way to accept it that this program has itself
 * makes them a member of those projects; the ways of the sign-in provider are tested in cloud/clerk.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { runInviteExpirySweep } from "../../workers/invite-expiry.worker.js";
import { __setScryptParamsForTests } from "../auth/password.service.js";
import {
  acceptInvite,
  acceptInviteWithPassword,
  acceptPendingInvitesForUser,
  declineInvite,
  resendWorkspaceInvite,
  withdrawWorkspaceInvite,
} from "../invite.service.js";
import { accessWorld, type AccessWorld } from "../project-access/__tests__/world.js";
import { setProjectAccessListener } from "../project-access/changes.js";
import { inviteWorkspaceMember } from "../workspace.service.js";

let w: AccessWorld;
let guestRole: string;
const told = vi.fn<(change: { workspaceId: string }) => Promise<void>>(async () => undefined);
beforeEach(async () => {
  __setScryptParamsForTests({ N: 1024, r: 8, p: 1 });
  told.mockClear();
  setProjectAccessListener(told);
  w = await accessWorld();
  guestRole = await w.role("own", { name: "Guest", isBuiltIn: true });
});
afterEach(() => setProjectAccessListener(null));

const uniqueEmail = () => `gina-${Math.random().toString(36).slice(2, 8)}@example.test`;

async function invite(email: string, projectIds: string[]) {
  const result = await inviteWorkspaceMember(prisma, w.workspaceId, { email, role: "GUEST", projectIds }, w.owner);
  if (!("data" in result)) throw new Error(JSON.stringify(result));
  return result.data;
}
const projectsOf = async (userId: string) =>
  (await prisma.projectMember.findMany({ where: { userId }, select: { projectId: true } })).map(({ projectId }) => projectId).sort();
const membership = (userId: string) =>
  prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId: w.workspaceId, userId } });

const password = { name: "Gina", password: "helix-table-44", sessionCookie: null, ipAddress: "198.51.100.1", userAgent: null };

const waysToAccept = {
  "the link, signed in with an account": async (email: string, projectIds: string[]) => {
    const account = await prisma.user.create({ data: { clerkId: `c_${email}`, email, name: "Gina" } });
    const { token } = await invite(email, projectIds);
    expect(await acceptInvite(prisma, token, account)).toMatchObject({ ok: true });
    return account.id;
  },
  "the link, with an account made after the invitation": async (email: string, projectIds: string[]) => {
    const { token } = await invite(email, projectIds);
    // An address with other capitals is another row, so the membership moves to it.
    const account = await prisma.user.create({ data: { clerkId: `c_${email}`, email: email.toUpperCase(), name: "Gina" } });
    expect(await acceptInvite(prisma, token, account)).toMatchObject({ ok: true });
    return account.id;
  },
  "the link, with a new password": async (email: string, projectIds: string[]) => {
    const { token, member } = await invite(email, projectIds);
    expect(await acceptInviteWithPassword(prisma, null, { token, ...password })).toMatchObject({ ok: true });
    return member.userId;
  },
};

for (const [way, accept] of Object.entries(waysToAccept)) {
  it(`${way}: the guest joins the projects of the invitation, and open screens hear of it afterwards`, async () => {
    const [first, second] = [await w.project(), await w.project()];
    await w.project();
    const joinedWhenTold: number[] = [];
    told.mockImplementation(async () => {
      joinedWhenTold.push(await prisma.projectMember.count({ where: { projectId: first } }));
    });
    const guest = await accept(uniqueEmail(), [first, second]);

    expect(await projectsOf(guest)).toEqual([first, second].sort());
    expect(await membership(guest)).toMatchObject({ role: "GUEST", roleId: guestRole, isActive: true, inviteProjectIds: [] });
    expect(told).toHaveBeenCalledWith({ workspaceId: w.workspaceId });
    expect(joinedWhenTold).toEqual([1]);
  });
}

it("a project deleted meanwhile and one moved to another workspace stay closed", async () => {
  const [open, deleted, moved] = [await w.project(), await w.project(), await w.project()];
  const { token, member } = await invite(uniqueEmail(), [open, deleted, moved]);
  await prisma.project.update({ where: { id: deleted }, data: { deletedAt: new Date() } });
  const other = await accessWorld();
  await prisma.project.update({ where: { id: moved }, data: { workspaceId: other.workspaceId } });

  await acceptInviteWithPassword(prisma, null, { token, ...password });
  expect(await projectsOf(member.userId)).toEqual([open]);
});

it("a sign-up with the invited address opens the projects of running invitations, not of one that ran out", async () => {
  const projectId = await w.project();
  const runningOut = await invite(uniqueEmail(), [projectId]);
  await prisma.workspaceMember.update({ where: { id: runningOut.member.id }, data: { inviteExpiresAt: new Date(Date.now() - 1000) } });
  const running = await invite(uniqueEmail(), [projectId]);

  for (const { member } of [runningOut, running]) await prisma.$transaction((tx) => acceptPendingInvitesForUser(tx, member.userId));
  expect(await projectsOf(runningOut.member.userId)).toEqual([]);
  expect(await projectsOf(running.member.userId)).toEqual([projectId]);
  expect(await membership(running.member.userId)).toMatchObject({ inviteProjectIds: [] });
});

it("declined, withdrawn or run out, the list is gone; a new invitation brings its own; a new link keeps it", async () => {
  const [first, second] = [await w.project(), await w.project()];
  const email = uniqueEmail();
  const account = await prisma.user.create({ data: { clerkId: `c_${email}`, email, name: "Gina" } });
  const endings = [
    async ({ token }: Awaited<ReturnType<typeof invite>>) => declineInvite(prisma, token, account),
    async ({ member }: Awaited<ReturnType<typeof invite>>) => withdrawWorkspaceInvite(prisma, w.workspaceId, member.id, w.owner),
    async ({ member }: Awaited<ReturnType<typeof invite>>) => {
      await prisma.workspaceMember.update({ where: { id: member.id }, data: { inviteExpiresAt: new Date(Date.now() - 1000) } });
      await runInviteExpirySweep();
    },
  ];
  for (const end of endings) {
    await end(await invite(email, [first]));
    expect(await prisma.workspaceMember.count({ where: { userId: account.id } })).toBe(0);
  }
  expect(await projectsOf(account.id)).toEqual([]);

  const { member } = await invite(email, [second]);
  const renewed = await resendWorkspaceInvite(prisma, w.workspaceId, member.id);
  if (!("token" in renewed)) throw new Error(JSON.stringify(renewed));
  await acceptInvite(prisma, renewed.token, account);
  expect(await projectsOf(account.id)).toEqual([second]);
});

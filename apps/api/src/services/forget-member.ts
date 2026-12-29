import type { Prisma } from "@prisma/client";
import { handleOwnerLeft, type OwnerLeftNotice, type OwnerLeftReason } from "./workflow/owner-left.service.js";

/**
 * What a membership brought with it goes with the membership: projects, teams, roles held besides, permissions, roles in
 * spaces. Otherwise somebody who is removed and later invited as a guest with one project would open all the old ones
 * again (spec 086), and somebody removed would look like a helper from outside and keep a space (spec 088). A deactivated
 * member keeps everything and gets it back.
 *
 * `since`: an invitation that ends takes only the roles in spaces that were given after it. A helper from outside who
 * declines to become a member stays a helper.
 */
export async function forgetMember(
  tx: Prisma.TransactionClient,
  workspaceId: string,
  userId: string,
  { since }: { since?: Date } = {},
): Promise<void> {
  await tx.projectMember.deleteMany({ where: { userId, project: { workspaceId } } });
  await tx.teamMember.deleteMany({ where: { userId, team: { workspaceId } } });
  await tx.team.updateMany({ where: { workspaceId, leadId: userId }, data: { leadId: null } });
  await tx.workspaceRoleMember.deleteMany({ where: { workspaceId, userId } });
  await tx.permission.deleteMany({ where: { workspaceId, subjectType: "USER", subjectId: userId } });
  await tx.spaceRole.deleteMany({
    where: { subjectType: "user", subjectId: userId, space: { workspaceId }, ...(since ? { createdAt: { gte: since } } : {}) },
  });
}

type Leaver = { workspaceId: string; userId: string; reason: OwnerLeftReason };

/**
 * What the work of somebody who leaves does from then on: their interfaces of tables stop, because the person behind them
 * sees the table no longer, and their workflows pause and go to the owner. The caller sends the notices after the commit.
 */
export async function endWorkOf(tx: Prisma.TransactionClient, { workspaceId, userId, reason }: Leaver): Promise<OwnerLeftNotice[]> {
  await tx.dataTableApi.updateMany({
    where: { workspaceId, createdById: userId, status: "active" },
    data: { status: "disabled", disabledReason: "access_lost" },
  });
  return handleOwnerLeft(tx, { workspaceId, userId, reason });
}

/** Switches a membership off. Teams, projects and the role stay, for the day the person comes back. */
export async function switchOffMembership(tx: Prisma.TransactionClient, { memberId, ...leaver }: Leaver & { memberId: string }): Promise<OwnerLeftNotice[]> {
  await tx.workspaceMember.update({ where: { id: memberId }, data: { isActive: false, deactivatedAt: new Date() } });
  return endWorkOf(tx, leaver);
}

/**
 * An invitation accepted with another account: what was prepared for the invited person goes over to that account. Rows
 * that the account has already stay as they are.
 */
export async function moveMembership(tx: Prisma.TransactionClient, workspaceId: string, from: string, to: string): Promise<void> {
  const [projects, teams, roles, permissions, spaceRoles] = await Promise.all([
    tx.projectMember.findMany({ where: { userId: from, project: { workspaceId } } }),
    tx.teamMember.findMany({ where: { userId: from, team: { workspaceId } } }),
    tx.workspaceRoleMember.findMany({ where: { workspaceId, userId: from } }),
    tx.permission.findMany({ where: { workspaceId, subjectType: "USER", subjectId: from } }),
    tx.spaceRole.findMany({ where: { subjectType: "user", subjectId: from, space: { workspaceId } } }),
  ]);
  const over = <T extends { id: string }>(rows: T[]) => rows.map(({ id: _id, ...row }) => row);
  await tx.projectMember.createMany({ data: over(projects).map((row) => ({ ...row, userId: to })), skipDuplicates: true });
  await tx.teamMember.createMany({ data: over(teams).map((row) => ({ ...row, userId: to })), skipDuplicates: true });
  await tx.workspaceRoleMember.createMany({ data: over(roles).map((row) => ({ ...row, userId: to })), skipDuplicates: true });
  // A permission for "all" has no resource, and the database takes two of those for different ones.
  const held = await tx.permission.findMany({ where: { workspaceId, subjectType: "USER", subjectId: to } });
  const isNew = (row: (typeof permissions)[number]) =>
    !held.some((other) => other.resourceType === row.resourceType && other.resourceId === row.resourceId);
  await tx.permission.createMany({ data: over(permissions.filter(isNew)).map((row) => ({ ...row, subjectId: to })), skipDuplicates: true });
  await tx.spaceRole.createMany({ data: over(spaceRoles).map((row) => ({ ...row, subjectId: to })), skipDuplicates: true });
  await tx.team.updateMany({ where: { workspaceId, leadId: from }, data: { leadId: to } });
  await forgetMember(tx, workspaceId, from);
}

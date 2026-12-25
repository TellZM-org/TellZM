import type { Prisma, PrismaClient } from "@prisma/client";
import { getProjectAccess, projectWhere } from "./project-access/index.js";

/**
 * Whom somebody may see in lists of people (spec 086, US4). A guest is somebody from outside and does not get the whole
 * staff: only themselves, the owners and admins, whom they can ask, and the members of the projects open to them. No
 * open invitations, and no address but their own. For everybody else nothing is left out; whether they may ask for a
 * list at all is decided before.
 */
export type VisiblePeople = { all: true } | { all: false; viewerId: string; userIds: ReadonlySet<string> };

const JOINED = {
  isActive: true,
  inviteTokenHash: null,
  user: { deletedAt: null, NOT: { clerkId: { startsWith: "placeholder_" } } },
} satisfies Prisma.WorkspaceMemberWhereInput;

export async function getVisiblePeople(prisma: PrismaClient, viewerId: string, workspaceId: string): Promise<VisiblePeople> {
  const viewer = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: viewerId } },
    select: { role: true },
  });
  return viewer?.role === "GUEST" ? seenByGuest(prisma, viewerId, [workspaceId]) : { all: true };
}

/**
 * The same for lists of a company, with its owners and admins too. A guest there is who holds nothing in it but the
 * membership of a guest in its workspaces; a personal workspace of their own does not count.
 */
export async function getVisiblePeopleOfCompany(prisma: PrismaClient, viewerId: string, companyId: string): Promise<VisiblePeople> {
  const [company, memberships] = await Promise.all([
    prisma.companyMember.findUnique({ where: { companyId_userId: { companyId, userId: viewerId } }, select: { role: true } }),
    prisma.workspaceMember.findMany({
      where: { ...JOINED, userId: viewerId, workspace: { companyId, deletedAt: null, isPersonal: false } },
      select: { role: true, workspaceId: true },
    }),
  ]);
  const isGuest = company?.role === "MEMBER" && memberships.length > 0 && memberships.every(({ role }) => role === "GUEST");
  if (!isGuest) return { all: true };
  const managers = await prisma.companyMember.findMany({
    where: { companyId, isActive: true, role: { in: ["OWNER", "ADMIN"] } },
    select: { userId: true },
  });
  return seenByGuest(prisma, viewerId, memberships.map(({ workspaceId }) => workspaceId), managers);
}

async function seenByGuest(
  prisma: PrismaClient,
  viewerId: string,
  workspaceIds: string[],
  managers: { userId: string }[] = [],
): Promise<VisiblePeople> {
  const userIds = new Set([viewerId, ...managers.map(({ userId }) => userId)]);
  for (const workspaceId of workspaceIds) {
    const access = await getProjectAccess(prisma, viewerId, workspaceId);
    const colleagues = await prisma.projectMember.findMany({
      where: { project: projectWhere(access) },
      select: { userId: true },
      distinct: ["userId"],
    });
    const seen = await prisma.workspaceMember.findMany({
      where: {
        ...JOINED,
        workspaceId,
        OR: [{ role: { in: ["OWNER", "ADMIN"] } }, { userId: { in: colleagues.map(({ userId }) => userId) } }],
      },
      select: { userId: true },
    });
    for (const { userId } of seen) userIds.add(userId);
  }
  return { all: false, viewerId, userIds };
}

export function seesPerson(visible: VisiblePeople, userId: string): boolean {
  return visible.all || visible.userIds.has(userId);
}

/** A person of such a list without what the viewer may not read. The screens show the address where a name is missing. */
export function withoutAddress<T extends { id: string; name: string | null; email: string }>(visible: VisiblePeople, person: T): T {
  if (visible.all || person.id === visible.viewerId) return person;
  return { ...person, name: person.name ?? "Somebody", email: "" };
}

import type { MemberRole, Prisma, PrismaClient } from "@prisma/client";
import { capabilityToBool, type CapabilityValue } from "@axon/shared-types";
import { hasCapability } from "./permission-resolver.service.js";
import { administratorWhere } from "./administrators.js";
import { getProjectAccess, projectWhere } from "./project-access/index.js";

/**
 * Whom somebody may see in lists of people (spec 086, US4). A guest is somebody from outside and does not get the whole
 * staff: only themselves, the owners and admins, whom they can ask, and the members of the projects open to them. No
 * open invitations, and no address but their own. Whoever may not view the members sees everybody, so that people can be
 * chosen, but by name only (spec 088). For everybody else nothing is left out; whether they may ask for a list at all is
 * decided before.
 */
export type VisiblePeople = { all: true } | { all: false; viewerId: string; userIds: ReadonlySet<string> | "everybody" };

const JOINED = {
  isActive: true,
  inviteTokenHash: null,
  user: { deletedAt: null, NOT: { clerkId: { startsWith: "placeholder_" } } },
} satisfies Prisma.WorkspaceMemberWhereInput;

export async function getVisiblePeople(prisma: PrismaClient, viewerId: string, workspaceId: string): Promise<VisiblePeople> {
  // One statement: every board loads this list (query-count.test.ts).
  const [viewer] = await prisma.$queryRaw<{ role: MemberRole; rights: unknown[] }[]>`
    SELECT m."role"::text AS "role", ARRAY_REMOVE(ARRAY_AGG(r."capabilities" -> 'view_members'), NULL) AS "rights"
    FROM "WorkspaceMember" m
    LEFT JOIN "TeamMember" t ON t."userId" = m."userId" AND t."teamId" IN (SELECT "id" FROM "Team" WHERE "workspaceId" = m."workspaceId")
    LEFT JOIN "Team" team ON team."id" = t."teamId"
    LEFT JOIN "WorkspaceRole" r ON r."id" IN (m."roleId", team."roleId")
    WHERE m."workspaceId" = ${workspaceId} AND m."userId" = ${viewerId}
      AND m."isActive" AND EXISTS (SELECT 1 FROM "Workspace" w WHERE w."id" = m."workspaceId" AND w."deletedAt" IS NULL)
    GROUP BY m."id"`;
  if (viewer?.role === "GUEST") return seenByGuest(prisma, viewerId, [workspaceId]);
  if (viewer?.role === "OWNER" || viewer?.rights.some((right) => capabilityToBool(right as CapabilityValue))) return { all: true };
  // No role record, or the right comes with the access of an agency.
  if (await hasCapability(prisma, viewerId, workspaceId, "view_members")) return { all: true };
  return { all: false, viewerId, userIds: "everybody" };
}

/**
 * The same for lists of a company, with its owners and admins too. A guest there is who holds nothing in it but the
 * membership of a guest in its workspaces; a personal workspace of their own does not count. Addresses are for the owners and
 * admins of the company and for whoever may view the members of one of its workspaces.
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
  if (!isGuest) {
    if (company !== null && company.role !== "MEMBER") return { all: true };
    for (const { workspaceId } of memberships) {
      if (await hasCapability(prisma, viewerId, workspaceId, "view_members")) return { all: true };
    }
    return { all: false, viewerId, userIds: "everybody" };
  }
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
        OR: [administratorWhere(workspaceId), { userId: { in: colleagues.map(({ userId }) => userId) } }],
      },
      select: { userId: true },
    });
    for (const { userId } of seen) userIds.add(userId);
  }
  return { all: false, viewerId, userIds };
}

export function seesPerson(visible: VisiblePeople, userId: string): boolean {
  return visible.all || visible.userIds === "everybody" || visible.userIds.has(userId);
}

/** A person of such a list without what the viewer may not read. The screens show the address where a name is missing. */
export function withoutAddress<T extends { id: string; name: string | null; email: string }>(visible: VisiblePeople, person: T): T {
  if (visible.all || person.id === visible.viewerId) return person;
  return { ...person, name: person.name ?? "Somebody", email: "" };
}
